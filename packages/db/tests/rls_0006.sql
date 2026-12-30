BEGIN;
SET LOCAL TIME ZONE 'America/Los_Angeles';
CREATE ROLE courtside_0006_test_service LOGIN IN ROLE courtside_service, courtside_app;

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

SELECT pg_temp.expect_rows('SELECT FROM pg_class
  WHERE oid IN (''app.leaderboard_point_ledger''::regclass, ''app.clip_analysis_frames''::regclass)
    AND relrowsecurity AND relforcerowsecurity', 2);
SELECT pg_temp.expect_rows('SELECT FROM app.leaderboard_all_time', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.clip_analysis_frames', 0);

INSERT INTO app.users (id, email, is_minor, age_screened_at) VALUES
  ('46000000-0000-4000-8000-000000000001', '0006-viewer@example.test', false, now()),
  ('46000000-0000-4000-8000-000000000002', '0006-public@example.test', false, now()),
  ('46000000-0000-4000-8000-000000000003', '0006-private@example.test', false, now()),
  ('46000000-0000-4000-8000-000000000004', '0006-minor@example.test', true, now()),
  ('46000000-0000-4000-8000-000000000005', '0006-unscreened@example.test', false, NULL),
  ('46000000-0000-4000-8000-000000000006', '0006-blocked@example.test', false, now());
INSERT INTO app.leaderboard_settings (player_id, is_visible)
  SELECT id, email <> '0006-private@example.test' FROM app.users
  WHERE id::text LIKE '46000000-%' AND email <> '0006-viewer@example.test';
INSERT INTO app.blocks (blocker_id, blocked_id) VALUES
  ('46000000-0000-4000-8000-000000000006', '46000000-0000-4000-8000-000000000001');
INSERT INTO app.clubs (id, name, address, city, state, zip, timezone) VALUES
  ('46100000-0000-4000-8000-000000000003', 'Challenge fixture', '1 Fixture Way', 'Chicago', 'IL', '60601',
    'America/Chicago');
INSERT INTO app.session_logs (player_id, session_type, starts_at, ends_at)
  SELECT id, 'practice', now() - interval '2 hours', now() - interval '1 hour'
  FROM app.users WHERE id::text LIKE '46000000-%' AND email <> '0006-viewer@example.test';
INSERT INTO app.session_logs (player_id, session_type, starts_at, ends_at) VALUES
  ('46000000-0000-4000-8000-000000000002', 'practice', now() - interval '8 days 1 hour', now() - interval '8 days'),
  ('46000000-0000-4000-8000-000000000002', 'practice', now() - interval '31 days 1 hour', now() - interval '31 days');

SET LOCAL ROLE courtside_service;
INSERT INTO app.leaderboard_point_ledger (player_id, source_type, source_id, points, occurred_at)
  SELECT player_id, 'session_logged', id, 5, ends_at FROM app.session_logs
  WHERE player_id::text LIKE '46000000-%';
INSERT INTO app.challenges (id, title, metric, target, cadence, starts_at, ends_at, is_published,
  description, badge_label) VALUES
  ('46100000-0000-4000-8000-000000000001', 'Published', 'court_time_minutes', 10, 'weekly',
   now() - interval '1 day', now() + interval '6 days', true, 'Earn ten points', 'Ten'),
  ('46100000-0000-4000-8000-000000000002', 'Unpublished', 'verified_wins', 5, 'monthly',
   now() - interval '1 day', now() + interval '29 days', false, NULL, NULL);
INSERT INTO app.challenge_participants (challenge_id, player_id, progress)
  SELECT c.id, l.player_id,
    CASE WHEN l.player_id = '46000000-0000-4000-8000-000000000002' THEN 5 ELSE 10 END
  FROM app.challenges c CROSS JOIN app.leaderboard_point_ledger l
  WHERE c.id::text LIKE '46100000-%' AND l.occurred_at = now() - interval '1 hour';

INSERT INTO app.challenges (title, metric, target, cadence, starts_at, ends_at, club_id)
  SELECT 'ADR 0010', metric, 1, 'weekly', now(), now() + interval '7 days',
    CASE WHEN metric = 'club_hours' THEN '46100000-0000-4000-8000-000000000003'::uuid END
  FROM unnest(ARRAY['sessions_count', 'streak_days', 'club_hours']) AS metrics(metric);
SELECT pg_temp.expect_error('INSERT INTO app.challenges (title, metric, target, cadence, starts_at, ends_at, club_id)
  VALUES (''Clubless'', ''club_hours'', 1, ''weekly'', now(), now() + interval ''7 days'', NULL)', '23514');
\echo 'PASS: club_hours requires a club'
SELECT pg_temp.expect_rows('SELECT DISTINCT metric FROM app.challenges
  WHERE (id::text LIKE ''46100000-%'' OR title = ''ADR 0010'')
    AND metric IN (''court_time_minutes'', ''sessions_count'', ''verified_wins'', ''streak_days'', ''club_hours'')', 5);
DO $$
DECLARE
  rejected_metric text;
BEGIN
  FOREACH rejected_metric IN ARRAY ARRAY['points', 'matches_won', 'rally_streak'] LOOP
    PERFORM pg_temp.expect_error(format('INSERT INTO app.challenges (title, metric, target, cadence, starts_at, ends_at)
      VALUES (''Retired metric'', %L, 1, ''weekly'', now(), now() + interval ''7 days'')', rejected_metric), '23514');
  END LOOP;
END;
$$;
\echo 'PASS: challenges accept ADR 0010 metrics and reject retired 0006 values'

SELECT pg_temp.expect_rows('SELECT FROM app.leaderboard_all_time', 2);
SELECT pg_temp.expect_rows('SELECT FROM app.challenge_leaderboard WHERE challenge_id::text LIKE ''46100000-%''', 2);
SELECT pg_temp.expect_error('UPDATE app.leaderboard_point_ledger SET points = 10', '42501');
SELECT pg_temp.expect_error('DELETE FROM app.leaderboard_point_ledger', '42501');
SELECT pg_temp.expect_error('INSERT INTO app.leaderboard_point_ledger (player_id, source_type, source_id, points)
  SELECT player_id, source_type, source_id, points FROM app.leaderboard_point_ledger LIMIT 1', '23505');
SELECT pg_temp.expect_error('INSERT INTO app.leaderboard_point_ledger (player_id, source_type, source_id, points)
  VALUES (''46000000-0000-4000-8000-000000000002'', ''match_win'', gen_random_uuid(), 0)', '23514');
SELECT pg_temp.expect_error('INSERT INTO app.leaderboard_point_ledger (player_id, source_type, source_id, points)
  VALUES (''46000000-0000-4000-8000-000000000002'', ''match_win'', gen_random_uuid(), 50)', '23514');
SELECT pg_temp.expect_error('INSERT INTO app.leaderboard_point_ledger (player_id, source_type, source_id, points)
  SELECT player_id, ''session_logged'', id, 51 FROM app.session_logs
  WHERE player_id = ''46000000-0000-4000-8000-000000000002'' LIMIT 1', '23514');

SET LOCAL ROLE NONE;
SET LOCAL SESSION AUTHORIZATION courtside_0006_test_service;
SELECT pg_temp.expect_rows('SELECT FROM app.leaderboard_all_time', 2);
SET LOCAL ROLE courtside_app;
SELECT pg_temp.expect_rows('SELECT FROM app.leaderboard_all_time', 0);
RESET SESSION AUTHORIZATION;

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '';
SELECT pg_temp.expect_rows('SELECT FROM app.leaderboard_point_ledger', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.challenge_leaderboard', 0);

SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000001';

SELECT pg_temp.expect_rows('SELECT FROM app.challenge_participants
  WHERE challenge_id = ''46100000-0000-4000-8000-000000000001''', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.challenge_participants
  WHERE challenge_id = ''46100000-0000-4000-8000-000000000002''', 0);
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
SELECT pg_temp.expect_rows('SELECT FROM app.challenge_participants
  WHERE challenge_id = ''46100000-0000-4000-8000-000000000002'' AND player_id = app.current_user_id()', 1);
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000001';
\echo 'PASS: unpublished challenge progress is visible only to the participant'

DO $$
DECLARE
  public_id constant uuid := '46000000-0000-4000-8000-000000000002';
  leaderboard text;
  activities integer;
BEGIN
  PERFORM pg_temp.expect_rows('SELECT FROM app.leaderboard_point_ledger', 0);
  PERFORM pg_temp.expect_rows(format('SELECT FROM app.leaderboard_point_ledger WHERE player_id = %L', public_id), 0);
  FOR leaderboard, activities IN
    SELECT 'leaderboard_weekly', count(*) FROM unnest(ARRAY[interval '1 hour', interval '8 days', interval '31 days']) d
      WHERE now() - d >= (date_trunc('week', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
    UNION ALL
    SELECT 'leaderboard_monthly', count(*) FROM unnest(ARRAY[interval '1 hour', interval '8 days', interval '31 days']) d
      WHERE now() - d >= (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
    UNION ALL SELECT 'leaderboard_all_time', 3
  LOOP
    PERFORM pg_temp.expect_rows(format('SELECT FROM app.%I', leaderboard), (activities > 0)::integer);
    PERFORM pg_temp.expect_rows(format('SELECT FROM app.%I
      WHERE player_id = %L AND activity_count = %s AND total_points = %s
        AND last_activity_at = now() - interval ''1 hour'' AND rank = 1',
      leaderboard, public_id, activities, activities * 5), (activities > 0)::integer);
  END LOOP;
  PERFORM pg_temp.expect_rows('SELECT FROM app.challenge_leaderboard WHERE challenge_id::text LIKE ''46100000-%''', 1);
  PERFORM pg_temp.expect_rows(format('SELECT FROM app.challenge_leaderboard
    WHERE challenge_id = ''46100000-0000-4000-8000-000000000001'' AND player_id = %L AND progress = 5 AND rank = 1',
    public_id), 1);
  PERFORM pg_temp.expect_error('INSERT INTO app.leaderboard_point_ledger (player_id, source_type, source_id, points)
    VALUES (app.current_user_id(), ''match_win'', gen_random_uuid(), 1)', '42501');
  PERFORM pg_temp.expect_error('UPDATE app.leaderboard_point_ledger SET points = 10', '42501');
  PERFORM pg_temp.expect_error('DELETE FROM app.leaderboard_point_ledger', '42501');
END;
$$;

DO $$
DECLARE
  owner_no integer;
BEGIN
  FOR owner_no IN 3..6 LOOP
    PERFORM set_config('app.current_user_id', '46000000-0000-4000-8000-00000000000' || owner_no, true);
    PERFORM pg_temp.expect_rows('SELECT FROM app.leaderboard_point_ledger WHERE player_id = app.current_user_id()', 1);
    PERFORM pg_temp.expect_rows('SELECT FROM app.leaderboard_all_time WHERE player_id = app.current_user_id()', (owner_no = 6)::integer);
    PERFORM pg_temp.expect_rows('SELECT FROM app.challenge_leaderboard
      WHERE player_id = app.current_user_id() AND challenge_id::text LIKE ''46100000-%''', (owner_no = 6)::integer);
  END LOOP;
END;
$$;

\echo 'PASS: forced RLS, opt-in/screening/block privacy, own progress, leaderboard windows and append-only grants'

SAVEPOINT match_awards;
SET LOCAL ROLE NONE;
INSERT INTO app.matches (id, source, player_a_id, player_b_id, status, winner_id, confirmed_at) VALUES
  ('46100000-0000-4000-8000-000000000004', 'casual', '46000000-0000-4000-8000-000000000002',
    '46000000-0000-4000-8000-000000000001', 'confirmed', '46000000-0000-4000-8000-000000000002', clock_timestamp()),
  ('46100000-0000-4000-8000-000000000005', 'casual', '46000000-0000-4000-8000-000000000002',
    '46000000-0000-4000-8000-000000000001', 'confirmed', '46000000-0000-4000-8000-000000000002',
    clock_timestamp() + interval '1 day');
SELECT pg_temp.expect_rows('SELECT FROM app.matches WHERE id = ''46100000-0000-4000-8000-000000000004''
  AND confirmed_at > transaction_timestamp()', 1);
SET LOCAL ROLE courtside_service;
INSERT INTO app.leaderboard_point_ledger (player_id, source_type, source_id, points)
VALUES ('46000000-0000-4000-8000-000000000002', 'match_win', '46100000-0000-4000-8000-000000000004', 10);
SELECT pg_temp.expect_error('INSERT INTO app.leaderboard_point_ledger (player_id, source_type, source_id, points)
  VALUES (''46000000-0000-4000-8000-000000000002'', ''match_win'', ''46100000-0000-4000-8000-000000000005'', 10)',
  '23514');
SET LOCAL ROLE NONE;
SELECT pg_temp.expect_rows('SELECT FROM app.leaderboard_point_ledger l JOIN app.matches m ON m.id = l.source_id
  WHERE m.id = ''46100000-0000-4000-8000-000000000004'' AND l.occurred_at = m.confirmed_at', 1);
ROLLBACK TO SAVEPOINT match_awards;
\echo 'PASS: leaderboard awards accept same-transaction confirmations and reject future events'

SET LOCAL ROLE courtside_service;
INSERT INTO app.consent_records (user_id, purpose, policy_version)
  VALUES ('46000000-0000-4000-8000-000000000002', 'video_analysis', '1');

DO $$
DECLARE
  upload_sql constant text := 'INSERT INTO app.clips
    (id, user_id, storage_bucket, storage_key, original_filename, sha256_checksum, content_type, size_bytes)
    VALUES (''46200000-0000-4000-8000-000000000001'', ''46000000-0000-4000-8000-000000000002'',
      ''coach-videos'', ''owner/swing.mp4'', ''swing.mp4'', %L, ''video/mp4'', 65536)';
BEGIN
  PERFORM pg_temp.expect_error(format(upload_sql, 'bad-checksum'), '23514');
  PERFORM pg_temp.expect_rows(format(upload_sql, repeat('a', 64)), 1);
  PERFORM pg_temp.expect_error('UPDATE app.clips SET fps = 0 WHERE id = ''46200000-0000-4000-8000-000000000001''',
    '23514');
END;
$$;

UPDATE app.clips SET status = 'ready', width_px = 1920, height_px = 1080, fps = 29.97,
  frame_count = 90, codec = 'h264', upload_completed_at = now()
WHERE id = '46200000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT FROM app.clip_upload_metadata(''46200000-0000-4000-8000-000000000001'')
  WHERE storage_bucket = ''coach-videos'' AND original_filename = ''swing.mp4'' AND sha256_checksum = repeat(''a'', 64)
  AND storage_key = ''owner/swing.mp4'' AND content_type = ''video/mp4'' AND size_bytes = 65536
  AND width_px = 1920 AND height_px = 1080 AND fps = 29.97 AND frame_count = 90 AND codec = ''h264''
  AND upload_completed_at = now()', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.clip_purge_target(''46200000-0000-4000-8000-000000000001'')', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.clip_processing_metadata(''46300000-0000-4000-8000-000000000001'')', 0);

INSERT INTO app.ai_coach_jobs (id, user_id, kind, clip_id, idempotency_key, deadline_at) VALUES
  ('46300000-0000-4000-8000-000000000001', '46000000-0000-4000-8000-000000000002', 'clip_analysis',
   '46200000-0000-4000-8000-000000000001', '0006-video', now() + interval '1 hour');
SELECT pg_temp.expect_rows('SELECT FROM app.clip_processing_metadata(''46300000-0000-4000-8000-000000000001'')
  WHERE id = ''46200000-0000-4000-8000-000000000001'' AND status = ''ready''
    AND storage_key = ''owner/swing.mp4'' AND upload_completed_at = now()', 1);
INSERT INTO app.clip_analyses (id, job_id, clip_id, user_id, summary, hud) VALUES
  ('46400000-0000-4000-8000-000000000001', '46300000-0000-4000-8000-000000000001',
   '46200000-0000-4000-8000-000000000001', '46000000-0000-4000-8000-000000000002', 'Contact detected', '{}');

DO $$
DECLARE
  frame_sql constant text := 'INSERT INTO app.clip_analysis_frames
    (analysis_id, clip_id, user_id, frame_index, timestamp_ms, stroke_phase,
     landmarks, kinematics, hud_annotations, confidence)
    VALUES (''46400000-0000-4000-8000-000000000001'', ''46200000-0000-4000-8000-000000000001'',
      ''46000000-0000-4000-8000-000000000002'', %s, 734, ''contact'', %L,
      ''{"racket_speed_m_s":17.4}'', ''[{"label":"Contact"}]'', 0.975)';
BEGIN
  PERFORM pg_temp.expect_error(format(frame_sql, 22, '{}'), '23514');
  PERFORM pg_temp.expect_error(format(frame_sql, -1, '[]'), '23514');
  PERFORM pg_temp.expect_rows(format(frame_sql, 22, '[{"joint":"right_wrist","x":0.48,"y":0.65}]'), 1);
  PERFORM pg_temp.expect_rows(replace(format(frame_sql, 23, '[]'), '''contact''', '''trophy'''), 1);
  PERFORM pg_temp.expect_error(format(frame_sql, 22, '[]'), '23505');
  PERFORM pg_temp.expect_error('UPDATE app.clip_analysis_frames SET confidence = 0', '42501');
  PERFORM pg_temp.expect_error('DELETE FROM app.clip_analysis_frames', '42501');
END;
$$;

INSERT INTO app.ai_coach_spend_ledger (job_id, user_id, attempt, cost_microusd)
VALUES ('46300000-0000-4000-8000-000000000001', '46000000-0000-4000-8000-000000000002', 1, 1234);

SAVEPOINT expired_clip;
UPDATE app.clips SET expires_at = now() WHERE id = '46200000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT FROM app.clip_analysis_frames', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.clip_upload_metadata(''46200000-0000-4000-8000-000000000001'')', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.clip_processing_metadata(''46300000-0000-4000-8000-000000000001'')', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.clip_purge_target(''46200000-0000-4000-8000-000000000001'')
  WHERE id = ''46200000-0000-4000-8000-000000000001''
    AND storage_bucket = ''coach-videos'' AND storage_key = ''owner/swing.mp4''', 1);
SELECT pg_temp.expect_error('UPDATE app.clips SET width_px = 640
  WHERE id = ''46200000-0000-4000-8000-000000000001''', '42501');
ROLLBACK TO SAVEPOINT expired_clip;

SAVEPOINT deleted_job;
SET LOCAL ROLE NONE;
UPDATE app.ai_coach_jobs SET deleted_at = now() WHERE id = '46300000-0000-4000-8000-000000000001';
SET LOCAL ROLE courtside_service;
SELECT pg_temp.expect_rows('SELECT FROM app.clip_analysis_frames', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.clip_processing_metadata(''46300000-0000-4000-8000-000000000001'')', 0);
SELECT pg_temp.expect_error('INSERT INTO app.clip_analysis_frames (analysis_id, clip_id, user_id, frame_index, timestamp_ms)
  VALUES (''46400000-0000-4000-8000-000000000001'', ''46200000-0000-4000-8000-000000000001'',
    ''46000000-0000-4000-8000-000000000002'', 24, 767)', '42501');
ROLLBACK TO SAVEPOINT deleted_job;

DO $$
DECLARE
  blocked_by text;
BEGIN
  FOREACH blocked_by IN ARRAY ARRAY['deleted clip', 'revoked consent'] LOOP
    BEGIN
      UPDATE app.ai_coach_jobs SET status = 'running', attempts = 2
      WHERE id = '46300000-0000-4000-8000-000000000001';
      IF blocked_by = 'deleted clip' THEN
        UPDATE app.clips SET status = 'deleted' WHERE id = '46200000-0000-4000-8000-000000000001';
      ELSE
        UPDATE app.consent_records SET revoked_at = now()
        WHERE user_id = '46000000-0000-4000-8000-000000000002' AND purpose = 'video_analysis';
      END IF;
      PERFORM pg_temp.expect_rows('SELECT FROM app.clip_upload_metadata(''46200000-0000-4000-8000-000000000001'')', 0);
      PERFORM pg_temp.expect_rows('SELECT FROM app.clip_processing_metadata(''46300000-0000-4000-8000-000000000001'')', 0);
      PERFORM pg_temp.expect_rows('INSERT INTO app.ai_coach_spend_ledger (job_id, user_id, attempt, cost_microusd)
        SELECT id, user_id, attempts, 4321 FROM app.ai_coach_jobs
        WHERE id = ''46300000-0000-4000-8000-000000000001'' AND status = ''running''', 1);
      PERFORM pg_temp.expect_rows('UPDATE app.ai_coach_jobs SET status = ''failed'', finished_at = now()
        WHERE id = ''46300000-0000-4000-8000-000000000001'' AND status = ''running''', 1);
      RAISE SQLSTATE 'P0060';
    EXCEPTION WHEN SQLSTATE 'P0060' THEN
      NULL;
    END;
  END LOOP;
END;
$$;

\echo 'PASS: deleted clips and revoked consent still allow media-free job settlement'

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000001';

SELECT pg_temp.expect_rows('SELECT FROM app.clip_analysis_frames', 0);
SELECT pg_temp.expect_rows('DELETE FROM app.clip_analysis_frames', 0);

SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';

SELECT pg_temp.expect_rows('SELECT FROM app.clip_analysis_frames
  WHERE frame_index = 22 AND timestamp_ms = 734 AND stroke_phase = ''contact'' AND confidence = 0.975
    AND landmarks -> 0 ->> ''joint'' = ''right_wrist'' AND kinematics ->> ''racket_speed_m_s'' = ''17.4''
    AND hud_annotations -> 0 ->> ''label'' = ''Contact''', 1);
SELECT pg_temp.expect_error('SELECT storage_bucket FROM app.clips', '42501');
SELECT pg_temp.expect_error('SELECT FROM app.clip_upload_metadata(''46200000-0000-4000-8000-000000000001'')', '42501');
SELECT pg_temp.expect_error('SELECT FROM app.clip_processing_metadata(''46300000-0000-4000-8000-000000000001'')', '42501');
SELECT pg_temp.expect_error('SELECT FROM app.clip_purge_target(''46200000-0000-4000-8000-000000000001'')', '42501');

UPDATE app.consent_records SET revoked_at = now() WHERE user_id = app.current_user_id() AND purpose = 'video_analysis';
SELECT pg_temp.expect_rows('SELECT FROM app.clip_analysis_frames', 0);

SET LOCAL ROLE courtside_service;

SELECT pg_temp.expect_rows('SELECT FROM app.clip_analysis_frames', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.clip_upload_metadata(''46200000-0000-4000-8000-000000000001'')', 0);
SELECT pg_temp.expect_error('SELECT storage_key FROM app.clips', '42501');
SELECT pg_temp.expect_error('SELECT content_type, size_bytes, duration_ms FROM app.clips', '42501');
SELECT pg_temp.expect_error('INSERT INTO app.clip_analysis_frames (analysis_id, clip_id, user_id, frame_index, timestamp_ms)
  VALUES (''46400000-0000-4000-8000-000000000001'', ''46200000-0000-4000-8000-000000000001'',
    ''46000000-0000-4000-8000-000000000002'', 24, 767)', '42501');
UPDATE app.clips SET status = 'deleted' WHERE id = '46200000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT id FROM app.clips
  WHERE id = ''46200000-0000-4000-8000-000000000001'' AND status = ''deleted'' AND purged_at IS NULL', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.clip_purge_target(''46200000-0000-4000-8000-000000000001'')
  WHERE id = ''46200000-0000-4000-8000-000000000001''
    AND storage_bucket = ''coach-videos'' AND storage_key = ''owner/swing.mp4''', 1);
SELECT app.purge_clip('46200000-0000-4000-8000-000000000001');
SELECT app.purge_clip('46200000-0000-4000-8000-000000000001');
SELECT pg_temp.expect_rows('SELECT FROM app.clip_purge_target(''46200000-0000-4000-8000-000000000001'')', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.clip_analysis_frames', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.ai_coach_spend_ledger
  WHERE job_id = ''46300000-0000-4000-8000-000000000001'' AND attempt = 1 AND cost_microusd = 1234', 1);
SELECT pg_temp.expect_error('UPDATE app.clips SET width_px = 640
  WHERE id = ''46200000-0000-4000-8000-000000000001''', '42501');
SELECT pg_temp.expect_error('UPDATE app.clips SET content_type = ''video/webm''
  WHERE id = ''46200000-0000-4000-8000-000000000001''', '42501');
SELECT pg_temp.expect_error('UPDATE app.clips SET size_bytes = 123
  WHERE id = ''46200000-0000-4000-8000-000000000001''', '42501');
SELECT pg_temp.expect_error('UPDATE app.clips SET duration_ms = 123
  WHERE id = ''46200000-0000-4000-8000-000000000001''', '42501');
SELECT pg_temp.expect_error('UPDATE app.clips SET expires_at = now()
  WHERE id = ''46200000-0000-4000-8000-000000000001''', '42501');
SET LOCAL ROLE NONE;
SELECT pg_temp.expect_rows('SELECT FROM app.clips WHERE id = ''46200000-0000-4000-8000-000000000001''
  AND purged_at IS NOT NULL AND storage_key IS NULL AND storage_bucket IS NULL AND original_filename IS NULL
  AND sha256_checksum IS NULL AND width_px IS NULL AND height_px IS NULL AND fps IS NULL AND frame_count IS NULL
  AND codec IS NULL AND upload_completed_at IS NULL', 1);

\echo 'PASS: uploaded video metadata, real frame payload shapes, consent RLS and purge cascade'

SET LOCAL ROLE NONE;
SELECT pg_temp.expect_rows('SELECT FROM pg_class WHERE oid IN (''app.public_court_cities''::regclass, ''app.public_parks''::regclass,
  ''app.public_park_courts''::regclass, ''app.public_court_checkins''::regclass, ''app.public_court_sessions''::regclass,
  ''app.public_court_participants''::regclass, ''app.public_court_matchmaking_opt_ins''::regclass)
  AND relrowsecurity AND relforcerowsecurity', 7);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_checkins', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status', 0);
INSERT INTO app.user_roles (user_id, role)
  SELECT id, 'player' FROM app.users WHERE id::text LIKE '46000000-%';
INSERT INTO app.player_profiles (user_id, display_name, courtside_rating, self_reported_utr)
  VALUES ('46000000-0000-4000-8000-000000000002', 'Test Player', 1510, 5.50);

SET LOCAL ROLE courtside_service;
INSERT INTO app.public_parks (id, slug, name, latitude, longitude, court_count, surface, venue_type,
  max_group_run_players, source_url, verified_at)
VALUES ('46500000-0000-4000-8000-000000000001', '0006-active', 'Active', 41.9, -87.7, 2, 'hard', 'outdoor', 6, 'https://example.test', now());
INSERT INTO app.public_park_courts (id, park_id, court_number, surface, venue_type, has_lights)
VALUES ('46600000-0000-4000-8000-000000000001', '46500000-0000-4000-8000-000000000001', '1', 'grass', 'indoor', true);

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000004';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_cities WHERE (slug = ''chicago'' AND timezone = ''America/Chicago'' AND rollout_status = ''active'') OR (slug IN (''new-york-city'', ''san-francisco'') AND rollout_status = ''coming_soon'')', 3);
SELECT pg_temp.expect_rows('SELECT FROM app.public_parks WHERE slug IN (''mcfetridge-indoor'', ''california-park-outdoor'', ''athletic-field-park'') AND source_url LIKE ''https://www.chicagoparkdistrict.com/%'' AND verified_at IS NOT NULL', 3);
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_courts WHERE id = ''46600000-0000-4000-8000-000000000001'' AND venue_type = ''indoor'' AND surface = ''grass'' AND has_lights', 1);
SELECT pg_temp.expect_error('INSERT INTO app.public_court_checkins (park_id, court_id, player_id, open_courts_estimate, wait_minutes, surface_condition, crowdedness, court_issues, notes) VALUES (''46500000-0000-4000-8000-000000000001'', ''46600000-0000-4000-8000-000000000001'', app.current_user_id(), 1, 5, ''damp'', ''light'', ''{}'', NULL)', '42501');

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
SELECT pg_temp.expect_rows('INSERT INTO app.public_court_checkins (park_id, court_id, player_id, open_courts_estimate, wait_minutes, surface_condition, crowdedness, court_issues, notes) VALUES (''46500000-0000-4000-8000-000000000001'', ''46600000-0000-4000-8000-000000000001'', app.current_user_id(), 1, 5, ''damp'', ''light'', ''{cracked}'', ''Drying out'')', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_checkins WHERE checked_in_at = now() AND expires_at = now() + interval ''60 minutes'' AND notes = ''Drying out''', 1);
SELECT pg_temp.expect_error('INSERT INTO app.public_court_checkins (park_id, court_id, player_id, open_courts_estimate, wait_minutes, surface_condition, crowdedness, court_issues, notes) VALUES (''46500000-0000-4000-8000-000000000001'', ''46600000-0000-4000-8000-000000000001'', app.current_user_id(), 1, 241, ''damp'', ''light'', ''{}'', NULL)', '23514');
SELECT pg_temp.expect_error('INSERT INTO app.public_court_checkins (park_id, court_id, player_id, open_courts_estimate, wait_minutes, surface_condition, crowdedness, court_issues, notes) VALUES (''46500000-0000-4000-8000-000000000001'', ''46600000-0000-4000-8000-000000000001'', app.current_user_id(), 1, 2, ''damp'', ''light'', ''{cracked,cracked}'', NULL)', '23514');
SELECT pg_temp.expect_error('INSERT INTO app.public_court_checkins (park_id, player_id, checked_in_at) VALUES (''46500000-0000-4000-8000-000000000001'', app.current_user_id(), now() + interval ''1 day'')', '42501');
SELECT pg_temp.expect_error('UPDATE app.public_court_checkins SET wait_minutes = 0', '42501');

SET LOCAL ROLE NONE;
SET LOCAL app.current_user_id = '';
SET LOCAL SESSION AUTHORIZATION courtside_0006_test_service;
INSERT INTO app.public_court_checkins
  (park_id, court_id, player_id, open_courts_estimate, wait_minutes, surface_condition, crowdedness,
    court_issues, checked_in_at, expires_at)
VALUES ('46500000-0000-4000-8000-000000000001', '46600000-0000-4000-8000-000000000001', '46000000-0000-4000-8000-000000000003', 2, 15, 'wet', 'busy', '{standing_water}',
  now() + interval '1 day', now() - interval '1 day');
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_checkins WHERE player_id = ''46000000-0000-4000-8000-000000000003'' AND checked_in_at = now() AND expires_at = now() + interval ''60 minutes''', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status WHERE check_in_count_last_60m = 2', 1);
SET LOCAL ROLE courtside_app;
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status', 0);
RESET SESSION AUTHORIZATION;
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_checkins', 0);
SELECT pg_temp.expect_rows('DELETE FROM app.public_court_checkins', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status WHERE park_id = ''46500000-0000-4000-8000-000000000001'' AND open_courts = 1 AND wait_minutes = 5 AND surface_condition = ''wet'' AND crowdedness = ''busy''
  AND court_issues = ARRAY[''cracked'', ''standing_water''] AND check_in_count_last_60m = 2 AND NOT is_stale
  AND last_check_in_at = date_bin(interval ''15 minutes'', now(), ''2000-01-01 00:00:00+00''::timestamptz)', 1);
SELECT pg_temp.expect_error('SELECT player_id, notes FROM app.public_park_live_status', '42703');

SET LOCAL ROLE courtside_service;
UPDATE app.public_court_checkins SET moderation_status = 'hidden', moderated_at = now() WHERE player_id = '46000000-0000-4000-8000-000000000003';
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status WHERE park_id = ''46500000-0000-4000-8000-000000000001'' AND check_in_count_last_60m = 1 AND court_issues = ARRAY[''cracked'']', 1);
UPDATE app.public_park_courts SET is_active = false WHERE id = '46600000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status WHERE park_id = ''46500000-0000-4000-8000-000000000001''', 0);
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_checkins', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status WHERE park_id = ''46500000-0000-4000-8000-000000000001''', 0);
SET LOCAL ROLE courtside_service;
UPDATE app.public_park_courts SET is_active = true WHERE id = '46600000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status WHERE park_id = ''46500000-0000-4000-8000-000000000001''', 1);
UPDATE app.public_parks SET is_active = false WHERE id = '46500000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status WHERE park_id = ''46500000-0000-4000-8000-000000000001''', 0);
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status WHERE park_id = ''46500000-0000-4000-8000-000000000001''', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_checkins', 1);
SET LOCAL ROLE courtside_service;
UPDATE app.public_parks SET is_active = true WHERE id = '46500000-0000-4000-8000-000000000001';
SET LOCAL ROLE NONE;
UPDATE app.public_court_checkins SET checked_in_at = now() - interval '46 minutes',
  expires_at = now() + interval '14 minutes' WHERE player_id = '46000000-0000-4000-8000-000000000002';
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status WHERE park_id = ''46500000-0000-4000-8000-000000000001'' AND is_stale', 1);
UPDATE app.public_court_checkins SET checked_in_at = now() - interval '61 minutes',
  expires_at = now() - interval '1 minute' WHERE player_id = '46000000-0000-4000-8000-000000000002';
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status WHERE park_id = ''46500000-0000-4000-8000-000000000001''', 0);

\echo 'PASS: public park directory, forced RLS, check-in role/privacy boundaries and live status TTL'

SAVEPOINT atomic_checkin_receipt;
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
SELECT pg_temp.expect_rows('SELECT FROM pg_class WHERE oid = ''app.idempotency_keys''::regclass
  AND relrowsecurity AND relforcerowsecurity', 1);
INSERT INTO app.idempotency_keys (user_id, operation, key, request_fingerprint)
VALUES (app.current_user_id(), 'phase:POST:/api/v1/public-courts/46500000-0000-4000-8000-000000000001/check-ins',
  '0006-checkin', 'checkin-fingerprint'),
  (app.current_user_id(), 'phase:POST:/api/v1/public-courts/46500000-0000-4000-8000-000000000001/runs',
  '0006-run', 'run-fingerprint');
INSERT INTO app.public_court_checkins (park_id, player_id, open_courts_estimate, wait_minutes, crowdedness, surface_condition, notes)
VALUES ('46500000-0000-4000-8000-000000000001', app.current_user_id(), 1, 0, 'light', 'dry', 'receipt fixture');
SELECT pg_temp.expect_rows('UPDATE app.idempotency_keys SET response_status = 201, response_body = ''{}'',
  completed_at = clock_timestamp() WHERE key = ''0006-checkin''', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.idempotency_keys WHERE key = ''0006-checkin'' AND response_status = 201', 1);
SELECT pg_temp.expect_rows('DELETE FROM app.idempotency_keys WHERE key = ''0006-checkin''', 0);
SELECT pg_temp.expect_rows('UPDATE app.idempotency_keys SET response_status = 200 WHERE key = ''0006-checkin''', 0);
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT FROM app.idempotency_keys', 0);
SELECT pg_temp.expect_rows('UPDATE app.idempotency_keys SET response_status = 201, response_body = ''{}'',
  completed_at = clock_timestamp()', 0);
SELECT pg_temp.expect_rows('DELETE FROM app.idempotency_keys', 0);
SELECT pg_temp.expect_error('INSERT INTO app.idempotency_keys (user_id, operation, key, request_fingerprint)
  VALUES (''46000000-0000-4000-8000-000000000002'',
  ''phase:POST:/api/v1/public-courts/46500000-0000-4000-8000-000000000001/runs'', ''spoof'', ''fingerprint'')', '42501');
SELECT pg_temp.expect_error('INSERT INTO app.idempotency_keys (user_id, operation, key, request_fingerprint)
  VALUES (app.current_user_id(), ''phase:PUT:/api/v1/ai-coach/consent'', ''spoof'', ''fingerprint'')', '42501');
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
SELECT pg_temp.expect_rows('DELETE FROM app.idempotency_keys WHERE key = ''0006-run'' AND completed_at IS NULL', 1);
ROLLBACK TO SAVEPOINT atomic_checkin_receipt;
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
SELECT pg_temp.expect_rows('SELECT FROM app.idempotency_keys WHERE key = ''0006-checkin''', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_checkins WHERE notes = ''receipt fixture''', 0);
\echo 'PASS: actor-scoped public court receipt writes roll back with the check-in'

SAVEPOINT public_court_receipt_retention;
SET LOCAL ROLE courtside_service;
INSERT INTO app.idempotency_keys (user_id, operation, key, request_fingerprint, created_at)
VALUES ('46000000-0000-4000-8000-000000000002',
    'phase:POST:/api/v1/public-courts/46500000-0000-4000-8000-000000000001/runs',
    '0006-old-run', 'run-fingerprint', now() - interval '3 days'),
  ('46000000-0000-4000-8000-000000000002', 'phase:PUT:/api/v1/ai-coach/consent',
    '0006-coach-consent', 'consent-fingerprint', now());
SELECT pg_temp.expect_rows('UPDATE app.idempotency_keys SET response_status = 200, response_body = ''{}'',
  completed_at = clock_timestamp() WHERE key = ''0006-coach-consent''', 1);
SET LOCAL ROLE courtside_app;
SELECT pg_temp.expect_rows('SELECT response_body FROM app.idempotency_keys WHERE key = ''0006-coach-consent''', 0);
SELECT pg_temp.expect_rows('UPDATE app.idempotency_keys SET response_status = 201, response_body = ''{}'',
  completed_at = created_at WHERE key = ''0006-old-run''', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.idempotency_keys WHERE key = ''0006-old-run''
  AND completed_at >= now() AND completed_at <= clock_timestamp()', 1);
SET LOCAL ROLE courtside_service;
SELECT pg_temp.expect_rows('DELETE FROM app.idempotency_keys WHERE key = ''0006-old-run''', 0);
ROLLBACK TO SAVEPOINT public_court_receipt_retention;
\echo 'PASS: app receipt reads exclude unrelated operations and completion starts a fresh retention window'

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
INSERT INTO app.public_court_sessions (id, park_id, court_id, host_id, format, starts_at, ends_at, max_players)
VALUES ('46700000-0000-4000-8000-000000000001', '46500000-0000-4000-8000-000000000001',
  '46600000-0000-4000-8000-000000000001', app.current_user_id(), 'singles', now(),
  date_trunc('hour', now()) + interval '2 hours 17 minutes', 2);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_sessions WHERE id = ''46700000-0000-4000-8000-000000000001'' AND title IS NULL AND participant_count = 1', 1);
SELECT pg_temp.expect_rows('INSERT INTO app.public_court_participants (session_id, player_id) VALUES (''46700000-0000-4000-8000-000000000001'', app.current_user_id()) ON CONFLICT DO NOTHING', 0);
SELECT pg_temp.expect_error('UPDATE app.public_court_sessions SET participant_count = 0', '42501');
SELECT pg_temp.expect_error('INSERT INTO app.public_court_sessions (park_id, host_id, format, starts_at, ends_at, max_players)
 VALUES (''46500000-0000-4000-8000-000000000001'', app.current_user_id(), ''group'', now(), now() + interval ''1 hour'', 7)', '23514');
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000004';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_sessions WHERE id = ''46700000-0000-4000-8000-000000000001''', 0);
SELECT pg_temp.expect_error('INSERT INTO app.public_court_participants (session_id, player_id) VALUES (''46700000-0000-4000-8000-000000000001'', app.current_user_id())', '42501');
SET LOCAL ROLE courtside_service;
SELECT pg_temp.expect_error('INSERT INTO app.public_court_participants (session_id, player_id) VALUES (''46700000-0000-4000-8000-000000000001'', ''46000000-0000-4000-8000-000000000004'')', '42501');
DO $$
DECLARE terminal text;
BEGIN
  FOREACH terminal IN ARRAY ARRAY['cancelled', 'completed'] LOOP
    PERFORM pg_temp.expect_error(format('INSERT INTO app.public_court_sessions
      (park_id, host_id, starts_at, ends_at, status)
      VALUES (''46500000-0000-4000-8000-000000000001'', ''46000000-0000-4000-8000-000000000004'',
        now(), now() + interval ''1 hour'', %L)', terminal), '42501');
  END LOOP;
END;
$$;
SELECT pg_temp.expect_rows('INSERT INTO app.public_court_participants (session_id, player_id) VALUES (''46700000-0000-4000-8000-000000000001'', ''46000000-0000-4000-8000-000000000006'')', 1);
SELECT pg_temp.expect_error('INSERT INTO app.public_court_participants (session_id, player_id) VALUES (''46700000-0000-4000-8000-000000000001'', ''46000000-0000-4000-8000-000000000001'')', '42501');
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_sessions WHERE id = ''46700000-0000-4000-8000-000000000001'' AND status = ''full'' AND participant_count = 2', 1);
SELECT pg_temp.expect_rows('INSERT INTO app.public_court_participants (session_id, player_id) VALUES (''46700000-0000-4000-8000-000000000001'', ''46000000-0000-4000-8000-000000000003'')', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_participants WHERE session_id = ''46700000-0000-4000-8000-000000000001'' AND player_id = ''46000000-0000-4000-8000-000000000003'' AND status = ''waitlisted'' AND waitlist_position > 0', 1);
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000003';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_sessions', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_participants WHERE status = ''waitlisted'' AND player_id = app.current_user_id()', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_participants WHERE player_id <> app.current_user_id()', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_runs_discovery WHERE status = ''full'' AND spots_remaining = 0', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_runs_discovery
  WHERE waitlist_count = 1 AND ends_at = date_trunc(''hour'', now()) + interval ''3 hours''', 1);
SAVEPOINT same_hour_run;
SET LOCAL ROLE courtside_service;
UPDATE app.public_court_sessions
SET starts_at = date_trunc('hour', now(), 'UTC') + interval '1 hour 13 minutes',
  ends_at = date_trunc('hour', now(), 'UTC') + interval '1 hour 43 minutes'
WHERE id = '46700000-0000-4000-8000-000000000001';
SET LOCAL ROLE courtside_app;
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_runs_discovery
  WHERE starts_at = date_trunc(''hour'', now(), ''UTC'') + interval ''1 hour''
    AND ends_at = starts_at + interval ''1 hour''', 1);
SET LOCAL ROLE courtside_service;
UPDATE app.public_court_sessions SET ends_at = date_trunc('hour', now(), 'UTC') + interval '2 hours'
WHERE id = '46700000-0000-4000-8000-000000000001';
SET LOCAL ROLE courtside_app;
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_runs_discovery
  WHERE ends_at = date_trunc(''hour'', now(), ''UTC'') + interval ''2 hours''', 1);
ROLLBACK TO SAVEPOINT same_hour_run;
SELECT pg_temp.expect_error('SELECT host_id FROM app.public_court_runs_discovery', '42703');
SELECT pg_temp.expect_error('SELECT court_id FROM app.public_court_runs_discovery', '42703');
SAVEPOINT inactive_run_venue;
SET LOCAL ROLE courtside_service;
UPDATE app.public_parks SET is_active = false WHERE id = '46500000-0000-4000-8000-000000000001';
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000006';
SELECT pg_temp.expect_rows('DELETE FROM app.public_court_participants WHERE player_id = app.current_user_id()', 1);
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000003';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_participants WHERE status = ''waitlisted'' AND player_id = app.current_user_id()', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_runs_discovery', 0);
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_error('INSERT INTO app.public_court_participants (session_id, player_id)
  VALUES (''46700000-0000-4000-8000-000000000001'', app.current_user_id())', '42501');
SAVEPOINT venue_reopens;
SET LOCAL ROLE courtside_service;
UPDATE app.public_parks SET is_active = true WHERE id = '46500000-0000-4000-8000-000000000001';
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000006';
SELECT pg_temp.expect_rows('INSERT INTO app.public_court_participants (session_id, player_id)
  VALUES (''46700000-0000-4000-8000-000000000001'', app.current_user_id())', 1);
SET LOCAL ROLE courtside_service;
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_participants newcomer
  JOIN app.public_court_participants earlier ON earlier.session_id = newcomer.session_id
  WHERE newcomer.player_id = ''46000000-0000-4000-8000-000000000006''
    AND earlier.player_id = ''46000000-0000-4000-8000-000000000003''
    AND newcomer.status = ''waitlisted'' AND earlier.status = ''waitlisted''
    AND newcomer.waitlist_position > earlier.waitlist_position', 1);
ROLLBACK TO SAVEPOINT venue_reopens;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
SELECT pg_temp.expect_rows('UPDATE app.public_court_sessions SET status = ''cancelled''
  WHERE id = ''46700000-0000-4000-8000-000000000001''', 1);
ROLLBACK TO SAVEPOINT inactive_run_venue;
SAVEPOINT ineligible_run_host;
SET LOCAL ROLE courtside_service;
DELETE FROM app.user_roles WHERE user_id = '46000000-0000-4000-8000-000000000002' AND role = 'player';
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000006';
SELECT pg_temp.expect_rows('DELETE FROM app.public_court_participants WHERE player_id = app.current_user_id()', 1);
SET LOCAL ROLE courtside_service;
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_participants WHERE player_id =
  ''46000000-0000-4000-8000-000000000003'' AND status = ''waitlisted''', 1);
SELECT pg_temp.expect_error('INSERT INTO app.public_court_participants (session_id, player_id)
  VALUES (''46700000-0000-4000-8000-000000000001'', ''46000000-0000-4000-8000-000000000006'')', '42501');
SELECT pg_temp.expect_rows('UPDATE app.public_court_sessions SET status = ''cancelled''
  WHERE id = ''46700000-0000-4000-8000-000000000001''', 1);
ROLLBACK TO SAVEPOINT ineligible_run_host;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_sessions WHERE id = ''46700000-0000-4000-8000-000000000001''', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_runs_discovery', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_participants WHERE session_id = ''46700000-0000-4000-8000-000000000001''', 0);
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_participants WHERE session_id = ''46700000-0000-4000-8000-000000000001''', 2);
SELECT pg_temp.expect_rows('DELETE FROM app.public_court_participants WHERE player_id = app.current_user_id()', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_participants WHERE session_id = ''46700000-0000-4000-8000-000000000001'' AND player_id = ''46000000-0000-4000-8000-000000000003'' AND status = ''joined'' AND waitlist_position IS NULL', 1);
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000006';
SELECT pg_temp.expect_rows('DELETE FROM app.public_court_participants WHERE player_id = app.current_user_id()', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_runs_discovery WHERE session_id = ''46700000-0000-4000-8000-000000000001'' AND status = ''open'' AND spots_remaining = 1', 1);
SAVEPOINT coarse_run_expiry;
SET LOCAL ROLE courtside_service;
UPDATE app.public_court_sessions
SET starts_at = date_trunc('hour', now(), 'UTC') - interval '1 hour', ends_at = now()
WHERE id = '46700000-0000-4000-8000-000000000001';
SET LOCAL ROLE courtside_app;
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_runs_discovery
  WHERE (is_closed, spots_remaining) = (false, 1) AND ends_at > now()
    AND session_id = ''46700000-0000-4000-8000-000000000001''',
  (now() <> date_trunc('hour', now(), 'UTC'))::integer);
SELECT pg_temp.expect_error('INSERT INTO app.public_court_participants (session_id, player_id)
  VALUES (''46700000-0000-4000-8000-000000000001'', app.current_user_id())', '23514');
SET LOCAL ROLE courtside_service;
UPDATE app.public_court_sessions SET ends_at = date_trunc('hour', now(), 'UTC')
WHERE id = '46700000-0000-4000-8000-000000000001';
SET LOCAL ROLE courtside_app;
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_runs_discovery
  WHERE (is_closed, spots_remaining) = (true, 0) AND ends_at <= now()
    AND session_id = ''46700000-0000-4000-8000-000000000001''', 1);
ROLLBACK TO SAVEPOINT coarse_run_expiry;
SAVEPOINT host_blocks_joined_player;
SET LOCAL ROLE NONE;
INSERT INTO app.blocks (blocker_id, blocked_id) VALUES
  ('46000000-0000-4000-8000-000000000003', '46000000-0000-4000-8000-000000000002');
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000003';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_sessions WHERE id = ''46700000-0000-4000-8000-000000000001''', 0);
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_sessions WHERE id = ''46700000-0000-4000-8000-000000000001''', 1);
SELECT pg_temp.expect_rows('UPDATE app.public_court_sessions SET status = ''cancelled''
  WHERE id = ''46700000-0000-4000-8000-000000000001''', 1);
ROLLBACK TO SAVEPOINT host_blocks_joined_player;
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
SELECT pg_temp.expect_rows('UPDATE app.public_court_sessions SET status = ''cancelled'' WHERE id = ''46700000-0000-4000-8000-000000000001''', 1);
SELECT pg_temp.expect_error('UPDATE app.public_court_sessions SET status = ''open''
  WHERE id = ''46700000-0000-4000-8000-000000000001''', '23514');
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_sessions WHERE id = ''46700000-0000-4000-8000-000000000001''', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_runs_discovery WHERE session_id = ''46700000-0000-4000-8000-000000000001''
  AND status = ''cancelled'' AND is_closed AND starts_at = date_trunc(''hour'', now())', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_participants WHERE session_id = ''46700000-0000-4000-8000-000000000001''', 0);
SELECT pg_temp.expect_error('INSERT INTO app.public_court_participants (session_id, player_id) VALUES (''46700000-0000-4000-8000-000000000001'', app.current_user_id())', '23514');
SET LOCAL ROLE courtside_service;
SELECT pg_temp.expect_error('UPDATE app.public_court_sessions SET status = ''open''
  WHERE id = ''46700000-0000-4000-8000-000000000001''', '23514');
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
SELECT pg_temp.expect_rows('DELETE FROM app.public_court_sessions WHERE id = ''46700000-0000-4000-8000-000000000001''', 1);
SET LOCAL ROLE courtside_service;
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_participants', 0);
INSERT INTO app.public_court_sessions (id, park_id, host_id, starts_at, ends_at, status)
VALUES ('46700000-0000-4000-8000-000000000002', '46500000-0000-4000-8000-000000000001',
  '46000000-0000-4000-8000-000000000002', now(), now() + interval '1 hour', 'completed');
SELECT pg_temp.expect_error('UPDATE app.public_court_sessions SET status = ''open''
  WHERE id = ''46700000-0000-4000-8000-000000000002''', '23514');

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
INSERT INTO app.public_court_matchmaking_opt_ins
  (player_id, opted_in, interested_court_ids, share_playstyle, share_rating, preferred_formats, playstyle)
VALUES (app.current_user_id(), true, ARRAY['46500000-0000-4000-8000-000000000001'::uuid], true, 'self_reported_utr', '{hitting}', 'counterpuncher');
SELECT pg_temp.expect_error('UPDATE app.public_court_matchmaking_opt_ins SET interested_court_ids = ARRAY[''46500000-0000-4000-8000-000000000001''::uuid, ''46500000-0000-4000-8000-000000000001''::uuid]', '42501');
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_matchmaking_opt_ins', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_matchmaking WHERE park_id = ''46500000-0000-4000-8000-000000000001'' AND player_id = ''46000000-0000-4000-8000-000000000002'' AND playstyle = ''counterpuncher''
  AND courtside_rating IS NULL AND self_reported_utr BETWEEN 5 AND 6 AND preferred_formats = ARRAY[''hitting'']', 1);
SAVEPOINT derived_playstyle;
SET LOCAL ROLE courtside_service;
INSERT INTO app.consent_records (user_id, purpose, policy_version)
  VALUES ('46000000-0000-4000-8000-000000000002', 'video_analysis', '1');
INSERT INTO app.clips (id, user_id, storage_key, content_type, size_bytes, status)
  VALUES ('46200000-0000-4000-8000-000000000002', '46000000-0000-4000-8000-000000000002',
    'owner/second-swing.mp4', 'video/mp4', 65536, 'ready');
INSERT INTO app.ai_coach_jobs (id, user_id, clip_id, kind, idempotency_key, deadline_at, status, finished_at)
  VALUES ('46300000-0000-4000-8000-000000000002', '46000000-0000-4000-8000-000000000002',
    '46200000-0000-4000-8000-000000000002', 'clip_analysis', '0006-playstyle',
    now() + interval '1 hour', 'succeeded', now());
INSERT INTO app.clip_analyses (job_id, clip_id, user_id, playstyle, summary, hud)
  VALUES ('46300000-0000-4000-8000-000000000002', '46200000-0000-4000-8000-000000000002',
    '46000000-0000-4000-8000-000000000002', 'all_court', 'All-court player', '{}');
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
UPDATE app.public_court_matchmaking_opt_ins SET playstyle = NULL;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_matchmaking WHERE playstyle = ''all_court''', 1);
SAVEPOINT unsuccessful_playstyle_jobs;
DO $$
DECLARE job_status text;
BEGIN
  FOREACH job_status IN ARRAY ARRAY['queued', 'failed', 'expired'] LOOP
    SET LOCAL ROLE courtside_service;
    UPDATE app.ai_coach_jobs SET status = job_status,
      finished_at = CASE WHEN job_status <> 'queued' THEN now() END
    WHERE id = '46300000-0000-4000-8000-000000000002';
    SET LOCAL ROLE courtside_app;
    PERFORM pg_temp.expect_rows('SELECT FROM app.public_court_matchmaking WHERE playstyle IS NULL', 1);
  END LOOP;
END;
$$;
ROLLBACK TO SAVEPOINT unsuccessful_playstyle_jobs;
\echo 'PASS: queued, failed and expired clip analysis jobs do not share playstyle'
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
UPDATE app.public_court_matchmaking_opt_ins SET share_playstyle = false;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_matchmaking WHERE playstyle IS NULL', 1);
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
UPDATE app.public_court_matchmaking_opt_ins SET share_playstyle = true;
UPDATE app.consent_records SET revoked_at = now() WHERE user_id = app.current_user_id()
  AND purpose = 'video_analysis' AND revoked_at IS NULL;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_matchmaking WHERE playstyle IS NULL', 1);
ROLLBACK TO SAVEPOINT derived_playstyle;
\echo 'PASS: matchmaking shares derived playstyle only while sharing and analysis consent are active'
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000004';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_matchmaking WHERE park_id = ''46500000-0000-4000-8000-000000000001''', 0);
SET LOCAL ROLE NONE;
INSERT INTO app.blocks (blocker_id, blocked_id) VALUES ('46000000-0000-4000-8000-000000000001', '46000000-0000-4000-8000-000000000002');
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_matchmaking WHERE park_id = ''46500000-0000-4000-8000-000000000001''', 0);
SET LOCAL ROLE NONE;
DELETE FROM app.blocks WHERE blocker_id = '46000000-0000-4000-8000-000000000001' AND blocked_id = '46000000-0000-4000-8000-000000000002';
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
UPDATE app.public_court_matchmaking_opt_ins SET opted_in = false;
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_matchmaking WHERE park_id = ''46500000-0000-4000-8000-000000000001''', 0);

\echo 'PASS: multi-city rollout, court attributes, session capacity and private matchmaking'

ROLLBACK;
