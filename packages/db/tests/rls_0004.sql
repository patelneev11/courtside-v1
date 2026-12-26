BEGIN;

CREATE FUNCTION pg_temp.expect_rows(statement text, expected integer) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  actual integer;
BEGIN
  EXECUTE statement;
  GET DIAGNOSTICS actual = ROW_COUNT;
  IF actual <> expected THEN
    RAISE EXCEPTION 'Expected % rows, got %: %', expected, actual, statement;
  END IF;
END;
$$;

CREATE FUNCTION pg_temp.expect_error(statement text, expected_state text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  actual_state text := 'success';
BEGIN
  BEGIN
    EXECUTE statement;
  EXCEPTION WHEN OTHERS THEN
    actual_state := SQLSTATE;
  END;
  IF actual_state <> expected_state THEN
    RAISE EXCEPTION 'Expected %, got %: %', expected_state, actual_state, statement;
  END IF;
END;
$$;

INSERT INTO app.session_logs (id, player_id, session_type, starts_at, ends_at) VALUES
  ('41200000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001',
    'practice', now(), now() + interval '1 hour'),
  ('41200000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000002',
    'practice', now(), now() + interval '1 hour');

INSERT INTO app.idempotency_keys (user_id, operation, key, request_fingerprint,
  response_status, response_body, created_at, completed_at) VALUES
  ('00000000-0000-4000-8000-000000000001', 'store-test', 'recent-complete', 'test',
    200, '{}', now() - interval '2 days', now() - interval '23 hours'),
  ('00000000-0000-4000-8000-000000000001', 'store-test', 'old-complete', 'test',
    200, '{}', now() - interval '2 days', now() - interval '25 hours');

INSERT INTO app.users (id, email, is_minor, age_screened_at) VALUES
  ('40000000-0000-4000-8000-000000000001', 'consent-minor@example.test', true, now()),
  ('40000000-0000-4000-8000-000000000002', 'consent-unscreened@example.test', false, NULL),
  ('40000000-0000-4000-8000-000000000003', 'ledger-deletion@example.test', false, now());

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';

DO $$
BEGIN
  INSERT INTO app.session_health_metrics (session_id, player_id, provider, distance_meters, active_calories)
    VALUES ('41200000-0000-4000-8000-000000000001', app.current_user_id(), 'manual', 1200, 300);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.session_health_metrics
    WHERE provider = ''manual'' AND distance_meters = 1200 AND active_calories = 300', 1);
  PERFORM pg_temp.expect_error('UPDATE app.session_health_metrics SET provider = NULL
    WHERE provider = ''manual''', '23502');
  PERFORM pg_temp.expect_error('UPDATE app.session_health_metrics SET provider = ''invalid''
    WHERE provider = ''manual''', '23514');
  UPDATE app.consent_records SET revoked_at = now() WHERE purpose = 'health_data';
  PERFORM pg_temp.expect_error('UPDATE app.session_health_metrics SET steps = 1 WHERE provider = ''manual''', '42501');
END;
$$;

SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000002';

DO $$
DECLARE
  grant_sql constant text :=
    'INSERT INTO app.consent_records (user_id, purpose, policy_version, consumed_grant_key)
     VALUES (app.current_user_id(), ''ai_coach_health_data'', ''v1'', %L)';
BEGIN
  PERFORM pg_temp.expect_rows(format(grant_sql, 'test-grant'), 1);
  PERFORM pg_temp.expect_error(format(grant_sql, ''), '23514');
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.consent_records
    WHERE purpose = ''ai_coach_health_data'' AND consumed_grant_key = ''test-grant'' AND revoked_at IS NULL', 1);
  PERFORM pg_temp.expect_error('UPDATE app.consent_records SET consumed_grant_key = ''changed''
    WHERE purpose = ''ai_coach_health_data''', '42501');
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.session_health_metrics WHERE provider = ''manual''', 0);
  PERFORM pg_temp.expect_rows('DELETE FROM app.session_health_metrics WHERE provider = ''manual''', 0);
  PERFORM pg_temp.expect_error('INSERT INTO app.session_health_metrics (session_id, player_id, provider)
    VALUES (''41200000-0000-4000-8000-000000000002'', app.current_user_id(), ''manual'')', '42501');
  PERFORM pg_temp.expect_error('INSERT INTO app.connected_apps (user_id, provider)
    VALUES (app.current_user_id(), ''health_connect'')', '42501');
  UPDATE app.consent_records SET revoked_at = now() WHERE purpose = 'ai_coach_health_data';
  PERFORM pg_temp.expect_error(format(grant_sql, 'test-grant'), '23505');
END;
$$;

DO $$
DECLARE
  subject text;
BEGIN
  FOREACH subject IN ARRAY ARRAY['40000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000002']
  LOOP
    PERFORM set_config('app.current_user_id', subject, true);
    PERFORM pg_temp.expect_error('INSERT INTO app.consent_records
      (user_id, purpose, policy_version, consumed_grant_key)
      VALUES (app.current_user_id(), ''ai_coach_health_data'', ''v1'', ''denied-grant'')', '42501');
  END LOOP;
END;
$$;
\echo 'PASS: manual health metrics keep owner and consent RLS; AI Coach health grant stays separate and cannot be reused'

SET LOCAL ROLE courtside_service;
SET LOCAL TIME ZONE 'America/Chicago';

DO $$
DECLARE
  owner_id constant uuid := '00000000-0000-4000-8000-000000000001';
  other_id constant uuid := '00000000-0000-4000-8000-000000000002';
  job_id constant uuid := '41900000-0000-4000-8000-000000000001';
  deleted_user_job constant uuid := '41900000-0000-4000-8000-000000000002';
  deleted_user constant uuid := '40000000-0000-4000-8000-000000000003';
  job_sql constant text :=
    'INSERT INTO app.ai_coach_jobs (id, user_id, kind, idempotency_key, deadline_at,
      admitted_daily_limit_microusd, admitted_monthly_limit_microusd)
     VALUES (%L, %L, ''chat'', ''store-test'', now() + interval ''1 hour'', %L, %L)';
  spend_sql constant text :=
    'INSERT INTO app.ai_coach_spend_ledger (job_id, user_id, attempt, cost_microusd, recorded_at)
     VALUES (%L, %L, %L, %L, %L)';
BEGIN
  PERFORM pg_temp.expect_error('SELECT 1 FROM app.session_health_metrics WHERE provider = ''manual''', '42501');
  PERFORM pg_temp.expect_error(format(job_sql, job_id, owner_id, -1, 10000), '23514');
  PERFORM pg_temp.expect_error(format(job_sql, job_id, owner_id, 1000, -1), '23514');
  PERFORM pg_temp.expect_error(format(job_sql, job_id, owner_id, NULL, 10000), '23514');
  PERFORM pg_temp.expect_error(format(job_sql, job_id, owner_id, 1000, NULL), '23514');
  PERFORM pg_temp.expect_error(format(job_sql, job_id, owner_id, 1000, 999), '23514');
  PERFORM pg_temp.expect_rows(format(job_sql, job_id, owner_id, 1000, 10000), 1);
  PERFORM pg_temp.expect_rows(format(job_sql, deleted_user_job, deleted_user, NULL, NULL), 1);
  PERFORM pg_temp.expect_error(format('UPDATE app.ai_coach_jobs SET next_retry_at = admitted_at - interval ''1 second''
    WHERE id = %L', job_id), '23514');
  PERFORM pg_temp.expect_rows(format('UPDATE app.ai_coach_jobs SET next_retry_at = admitted_at + interval ''1 minute''
    WHERE id = %L', job_id), 1);
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.ai_coach_jobs WHERE id = %L
    AND next_retry_at = admitted_at + interval ''1 minute''
    AND admitted_daily_limit_microusd = 1000 AND admitted_monthly_limit_microusd = 10000', job_id), 1);
  PERFORM pg_temp.expect_error(format('UPDATE app.ai_coach_jobs SET admitted_daily_limit_microusd = 1
    WHERE id = %L', job_id), '42501');
  PERFORM pg_temp.expect_rows(format(spend_sql, job_id, owner_id, 1, 10, '2030-01-31 23:59:59+00'), 1);
  PERFORM pg_temp.expect_rows(format(spend_sql, job_id, owner_id, 2, 20, '2030-02-01 00:00:00+00'), 1);
  PERFORM pg_temp.expect_error(format(spend_sql, job_id, owner_id, 1, 5, '2030-02-01 00:00:00+00'), '23505');
  PERFORM pg_temp.expect_error(format(spend_sql, job_id, other_id, 3, 5, '2030-02-01 00:00:00+00'), '23503');
  PERFORM pg_temp.expect_error(format(spend_sql, job_id, owner_id, 0, 5, '2030-02-01 00:00:00+00'), '23514');
  PERFORM pg_temp.expect_error(format(spend_sql, job_id, owner_id, 3, -1, '2030-02-01 00:00:00+00'), '23514');
  PERFORM pg_temp.expect_error(format(spend_sql, NULL, owner_id, 3, 5, '2030-02-01 00:00:00+00'), '42501');
  PERFORM pg_temp.expect_error(format(spend_sql, job_id, NULL, 3, 5, '2030-02-01 00:00:00+00'), '42501');
  PERFORM pg_temp.expect_rows(format(spend_sql, deleted_user_job, deleted_user, 1, 30, '2030-03-01 00:00:00+00'), 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.ai_coach_spend_ledger
    WHERE recorded_at >= ''2030-02-01 00:00:00+00'' AND recorded_at < ''2030-02-02 00:00:00+00''
    HAVING sum(cost_microusd) = 20', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.ai_coach_spend_ledger
    WHERE recorded_at >= ''2030-02-01 00:00:00+00'' AND recorded_at < ''2030-03-01 00:00:00+00''
    HAVING sum(cost_microusd) = 20', 1);
  PERFORM pg_temp.expect_error('UPDATE app.ai_coach_spend_ledger SET cost_microusd = 0', '42501');
  PERFORM pg_temp.expect_error('DELETE FROM app.ai_coach_spend_ledger', '42501');
END;
$$;

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';

DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT status FROM app.ai_coach_jobs
    WHERE id = ''41900000-0000-4000-8000-000000000001''', 1);
  PERFORM pg_temp.expect_error('SELECT next_retry_at FROM app.ai_coach_jobs', '42501');
  PERFORM pg_temp.expect_error('SELECT admitted_daily_limit_microusd FROM app.ai_coach_jobs', '42501');
  PERFORM pg_temp.expect_error('SELECT admitted_monthly_limit_microusd FROM app.ai_coach_jobs', '42501');
  PERFORM pg_temp.expect_error('SELECT 1 FROM app.ai_coach_spend_ledger', '42501');
  PERFORM pg_temp.expect_error('INSERT INTO app.ai_coach_spend_ledger DEFAULT VALUES', '42501');
END;
$$;

SET LOCAL ROLE courtside_auth;

DO $$
BEGIN
  PERFORM pg_temp.expect_error('SELECT 1 FROM app.ai_coach_spend_ledger', '42501');
  PERFORM pg_temp.expect_error('INSERT INTO app.ai_coach_spend_ledger DEFAULT VALUES', '42501');
  PERFORM pg_temp.expect_error('UPDATE app.ai_coach_spend_ledger SET cost_microusd = 0', '42501');
  PERFORM pg_temp.expect_error('DELETE FROM app.ai_coach_spend_ledger', '42501');
END;
$$;
\echo 'PASS: AI Coach retry and admitted limits persist; only the service can read and append per-attempt spend'

SELECT pg_temp.expect_rows('DELETE FROM app.users WHERE id = ''40000000-0000-4000-8000-000000000003''', 1);

RESET ROLE;

DO $$
BEGIN
  PERFORM pg_temp.expect_rows('DELETE FROM app.ai_coach_jobs WHERE id = ''41900000-0000-4000-8000-000000000001''', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.ai_coach_spend_ledger
    WHERE job_id IS NULL AND user_id IS NULL AND
      ((attempt = 1 AND cost_microusd = 10 AND recorded_at = ''2030-01-31 23:59:59+00'')
        OR (attempt = 2 AND cost_microusd = 20 AND recorded_at = ''2030-02-01 00:00:00+00''))', 2);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.ai_coach_jobs WHERE id = ''41900000-0000-4000-8000-000000000002''', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.ai_coach_spend_ledger
    WHERE job_id IS NULL AND user_id IS NULL AND attempt = 1 AND cost_microusd = 30
      AND recorded_at = ''2030-03-01 00:00:00+00''', 1);
END;
$$;
\echo 'PASS: deleting a job or user clears both links and retains per-attempt spend'

SET LOCAL ROLE courtside_service;

DO $$
DECLARE
  owner_id constant uuid := '00000000-0000-4000-8000-000000000001';
  release_sql constant text :=
    'DELETE FROM app.idempotency_keys WHERE user_id = %L AND operation = ''store-test''
     AND key = %L AND request_fingerprint = ''test''';
BEGIN
  INSERT INTO app.idempotency_keys (user_id, operation, key, request_fingerprint)
    VALUES (owner_id, 'store-test', 'abandoned', 'test');
  PERFORM pg_temp.expect_rows(format(release_sql, owner_id, 'abandoned'), 1);
  PERFORM pg_temp.expect_rows(format(release_sql, owner_id, 'recent-complete'), 0);
  PERFORM pg_temp.expect_rows(format(release_sql, owner_id, 'old-complete'), 1);
  INSERT INTO app.idempotency_keys (user_id, operation, key, request_fingerprint)
    VALUES (owner_id, 'store-test', 'abandoned', 'test');
END;
$$;
\echo 'PASS: service can release and reacquire abandoned reservations; completed entries retain the 24-hour guard'

DO $$
DECLARE
  owner_id constant uuid := '00000000-0000-4000-8000-000000000001';
  division constant uuid := '30200000-0000-4000-8000-000000000001';
  enrollment_sql constant text :=
    'INSERT INTO app.enrollments (division_id, player_id, status) VALUES (%L, %L, %L)';
BEGIN
  PERFORM pg_temp.expect_rows(format('SELECT home_city, home_state FROM app.player_profiles WHERE user_id = %L
    AND home_city = ''Arlington Heights'' AND home_state = ''IL''', owner_id), 1);
  PERFORM pg_temp.expect_error('SELECT home_zip FROM app.player_profiles', '42501');
  PERFORM pg_temp.expect_error('SELECT home_radius_miles FROM app.player_profiles', '42501');
  PERFORM pg_temp.expect_error('UPDATE app.player_profiles SET home_city = ''Chicago''', '42501');

  PERFORM pg_temp.expect_error(format(enrollment_sql, division, owner_id, 'confirmed'), '23505');
  PERFORM pg_temp.expect_rows(format('UPDATE app.enrollments SET status = ''failed''
    WHERE division_id = %L AND player_id = %L AND status = ''confirmed''', division, owner_id), 1);
  PERFORM pg_temp.expect_rows(format(enrollment_sql, division, owner_id, 'pending'), 1);
  PERFORM pg_temp.expect_error(format(enrollment_sql, division, owner_id, 'pending'), '23505');
  PERFORM pg_temp.expect_error(format(enrollment_sql, division, owner_id, 'confirmed'), '23505');
  PERFORM pg_temp.expect_rows(format('UPDATE app.enrollments SET status = ''cancelled''
    WHERE division_id = %L AND player_id = %L AND status = ''pending''', division, owner_id), 1);
END;
$$;

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';

INSERT INTO app.enrollments (division_id, player_id)
  VALUES ('30200000-0000-4000-8000-000000000001', app.current_user_id());

SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000002';

DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT id FROM app.enrollments
    WHERE player_id = ''00000000-0000-4000-8000-000000000001''', 0);
  PERFORM pg_temp.expect_rows('SELECT home_city, home_state FROM app.player_profiles
    WHERE user_id = ''00000000-0000-4000-8000-000000000001''', 0);
END;
$$;
\echo 'PASS: service can read only coarse player location; enrollment retries allow one active row and preserve owner RLS'

ROLLBACK;
