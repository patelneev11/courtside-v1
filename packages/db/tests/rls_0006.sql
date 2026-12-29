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
  ('46100000-0000-4000-8000-000000000001', 'Published', 'points', 10, 'weekly',
   now() - interval '1 day', now() + interval '6 days', true, 'Earn ten points', 'Ten'),
  ('46100000-0000-4000-8000-000000000002', 'Unpublished', 'matches_won', 5, 'monthly',
   now() - interval '1 day', now() + interval '29 days', false, NULL, NULL);
INSERT INTO app.challenge_participants (challenge_id, player_id, progress)
  SELECT c.id, l.player_id,
    CASE WHEN l.player_id = '46000000-0000-4000-8000-000000000002' THEN 5 ELSE 10 END
  FROM app.challenges c CROSS JOIN app.leaderboard_point_ledger l
  WHERE c.id::text LIKE '46100000-%' AND l.occurred_at = now() - interval '1 hour';

SELECT pg_temp.expect_rows('SELECT FROM app.leaderboard_weekly', 5);
SELECT pg_temp.expect_rows('SELECT FROM app.challenge_leaderboard WHERE challenge_id::text LIKE ''46100000-%''', 5);
SELECT pg_temp.expect_error('UPDATE app.leaderboard_point_ledger SET points = 10', '42501');
SELECT pg_temp.expect_error('DELETE FROM app.leaderboard_point_ledger', '42501');
SELECT pg_temp.expect_error('INSERT INTO app.leaderboard_point_ledger (player_id, source_type, source_id, points)
  SELECT player_id, source_type, source_id, points FROM app.leaderboard_point_ledger LIMIT 1', '23505');
SELECT pg_temp.expect_error('INSERT INTO app.leaderboard_point_ledger (player_id, source_type, source_id, points)
  VALUES (''46000000-0000-4000-8000-000000000002'', ''match_win'', gen_random_uuid(), 0)', '23514');

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '';
SELECT pg_temp.expect_rows('SELECT FROM app.leaderboard_point_ledger', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.challenge_leaderboard', 0);

SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000001';

DO $$
DECLARE
  public_id constant uuid := '46000000-0000-4000-8000-000000000002';
  leaderboard text;
  activities integer;
BEGIN
  PERFORM pg_temp.expect_rows('SELECT FROM app.leaderboard_point_ledger', 3);
  PERFORM pg_temp.expect_rows(format('SELECT FROM app.leaderboard_point_ledger WHERE player_id = %L', public_id), 3);
  FOR leaderboard, activities IN
    SELECT * FROM (VALUES ('leaderboard_weekly', 1), ('leaderboard_monthly', 2), ('leaderboard_all_time', 3)) AS v
  LOOP
    PERFORM pg_temp.expect_rows(format('SELECT FROM app.%I', leaderboard), 1);
    PERFORM pg_temp.expect_rows(format('SELECT FROM app.%I
      WHERE player_id = %L AND activity_count = %s AND total_points = %s
        AND last_activity_at = now() - interval ''1 hour'' AND rank = 1',
      leaderboard, public_id, activities, activities * 5), 1);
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
    PERFORM pg_temp.expect_rows('SELECT FROM app.leaderboard_weekly WHERE player_id = app.current_user_id()', 1);
    PERFORM pg_temp.expect_rows('SELECT FROM app.challenge_leaderboard
      WHERE player_id = app.current_user_id() AND challenge_id::text LIKE ''46100000-%''', 1);
  END LOOP;
END;
$$;

\echo 'PASS: forced RLS, opt-in/screening/block privacy, own progress, leaderboard windows and append-only grants'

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
SELECT pg_temp.expect_rows('SELECT FROM app.clips WHERE id = ''46200000-0000-4000-8000-000000000001''
  AND storage_bucket = ''coach-videos'' AND original_filename = ''swing.mp4'' AND sha256_checksum = repeat(''a'', 64)
  AND width_px = 1920 AND height_px = 1080 AND fps = 29.97 AND frame_count = 90 AND codec = ''h264''
  AND upload_completed_at = now()', 1);

INSERT INTO app.ai_coach_jobs (id, user_id, kind, clip_id, idempotency_key, deadline_at) VALUES
  ('46300000-0000-4000-8000-000000000001', '46000000-0000-4000-8000-000000000002', 'clip_analysis',
   '46200000-0000-4000-8000-000000000001', '0006-video', now() + interval '1 hour');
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
  PERFORM pg_temp.expect_error(format(frame_sql, 22, '[]'), '23505');
  PERFORM pg_temp.expect_error('UPDATE app.clip_analysis_frames SET confidence = 0', '42501');
  PERFORM pg_temp.expect_error('DELETE FROM app.clip_analysis_frames', '42501');
END;
$$;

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

UPDATE app.consent_records SET revoked_at = now() WHERE user_id = app.current_user_id() AND purpose = 'video_analysis';
SELECT pg_temp.expect_rows('SELECT FROM app.clip_analysis_frames', 0);

SET LOCAL ROLE courtside_service;

SELECT pg_temp.expect_rows('SELECT FROM app.clip_analysis_frames', 1);
SELECT pg_temp.expect_error('INSERT INTO app.clip_analysis_frames (analysis_id, clip_id, user_id, frame_index, timestamp_ms)
  SELECT analysis_id, clip_id, user_id, 23, 767 FROM app.clip_analysis_frames', '42501');
UPDATE app.clips SET status = 'deleted' WHERE id = '46200000-0000-4000-8000-000000000001';
SELECT app.purge_clip('46200000-0000-4000-8000-000000000001');
SELECT pg_temp.expect_rows('SELECT FROM app.clip_analysis_frames', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.clips WHERE id = ''46200000-0000-4000-8000-000000000001''
  AND purged_at IS NOT NULL AND storage_key IS NULL AND storage_bucket IS NULL AND original_filename IS NULL
  AND sha256_checksum IS NULL AND width_px IS NULL AND height_px IS NULL AND fps IS NULL AND frame_count IS NULL
  AND codec IS NULL AND upload_completed_at IS NULL', 1);

\echo 'PASS: uploaded video metadata, real frame payload shapes, consent RLS and purge cascade'

SET LOCAL ROLE NONE;

SELECT pg_temp.expect_rows('SELECT FROM pg_class WHERE oid IN (
  ''app.public_parks''::regclass, ''app.public_park_courts''::regclass, ''app.public_court_checkins''::regclass)
  AND relrowsecurity AND relforcerowsecurity', 3);
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_checkins', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status', 0);

INSERT INTO app.user_roles (user_id, role) VALUES
  ('46000000-0000-4000-8000-000000000002', 'player'),
  ('46000000-0000-4000-8000-000000000004', 'player');

SET LOCAL ROLE courtside_service;
INSERT INTO app.public_parks (id, slug, name, neighborhood, latitude, longitude, court_count, surface, is_active) VALUES
  ('46500000-0000-4000-8000-000000000001', '0006-active', 'Active', 'Test', 41.9, -87.7, 2, 'hard', true),
  ('46500000-0000-4000-8000-000000000002', '0006-inactive', 'Inactive', 'Test', 41.9, -87.7, 1, 'hard', false);
INSERT INTO app.public_park_courts (id, park_id, court_number, surface) VALUES
  ('46600000-0000-4000-8000-000000000001', '46500000-0000-4000-8000-000000000001', '1', 'hard'),
  ('46600000-0000-4000-8000-000000000002', '46500000-0000-4000-8000-000000000001', '2', 'hard'),
  ('46600000-0000-4000-8000-000000000003', '46500000-0000-4000-8000-000000000002', '1', 'hard');
UPDATE app.public_park_courts SET is_active = false WHERE id = '46600000-0000-4000-8000-000000000002';

INSERT INTO app.public_court_checkins
  (park_id, player_id, availability_status, checked_in_at, expires_at) VALUES
  ('46500000-0000-4000-8000-000000000001', '46000000-0000-4000-8000-000000000002', 'closed',
    now() - interval '3 hours', now() - interval '1 hour'),
  ('46500000-0000-4000-8000-000000000001', '46000000-0000-4000-8000-000000000006', 'full',
    now() - interval '1 minute', now() + interval '1 hour'),
  ('46500000-0000-4000-8000-000000000002', '46000000-0000-4000-8000-000000000002', 'busy',
    now() - interval '1 minute', now() + interval '1 hour');

SELECT pg_temp.expect_rows('SELECT FROM app.public_parks WHERE slug LIKE ''0006-%''', 2);
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status
  WHERE park_id = ''46500000-0000-4000-8000-000000000001'' AND availability_status = ''full''', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status WHERE availability_status = ''closed''', 0);
SELECT pg_temp.expect_error('INSERT INTO app.public_court_checkins (park_id, court_id, player_id, availability_status)
  VALUES (''46500000-0000-4000-8000-000000000001'', ''46600000-0000-4000-8000-000000000003'',
    ''46000000-0000-4000-8000-000000000002'', ''open'')', '23503');

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '';

SELECT pg_temp.expect_rows('SELECT FROM app.public_parks
  WHERE slug LIKE ''0006-%'' AND city = ''Chicago'' AND state = ''IL''', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_courts WHERE id::text LIKE ''46600000-%''', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status', 0);

SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000004';
SELECT pg_temp.expect_error('INSERT INTO app.public_court_checkins (park_id, player_id, availability_status)
  VALUES (''46500000-0000-4000-8000-000000000001'', app.current_user_id(), ''open'')', '42501');

SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_error('INSERT INTO app.public_court_checkins (park_id, player_id, availability_status)
  VALUES (''46500000-0000-4000-8000-000000000001'', app.current_user_id(), ''open'')', '42501');
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_checkins', 0);
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status', 0);

SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';

SELECT pg_temp.expect_rows('SELECT FROM app.public_court_checkins WHERE availability_status = ''closed''', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status WHERE availability_status = ''closed''', 0);
SELECT pg_temp.expect_error('INSERT INTO app.public_court_checkins (park_id, player_id, availability_status)
  VALUES (''46500000-0000-4000-8000-000000000002'', app.current_user_id(), ''open'')', '42501');
SELECT pg_temp.expect_error('INSERT INTO app.public_court_checkins (park_id, court_id, player_id, availability_status)
  VALUES (''46500000-0000-4000-8000-000000000001'', ''46600000-0000-4000-8000-000000000002'',
    app.current_user_id(), ''open'')', '42501');
SELECT pg_temp.expect_error('INSERT INTO app.public_court_checkins (park_id, player_id, availability_status, expires_at)
  VALUES (''46500000-0000-4000-8000-000000000001'', app.current_user_id(), ''open'', now() + interval ''7 hours'')',
  '23514');
SELECT pg_temp.expect_error('INSERT INTO app.public_court_checkins
  (park_id, player_id, availability_status, checked_in_at, expires_at)
  VALUES (''46500000-0000-4000-8000-000000000001'', app.current_user_id(), ''open'',
    now() + interval ''1 day'', now() + interval ''1 day 2 hours'')', '42501');

SELECT pg_temp.expect_rows('INSERT INTO app.public_court_checkins
  (park_id, court_id, player_id, availability_status, open_courts_estimate, wait_minutes, surface_condition, notes)
  VALUES (''46500000-0000-4000-8000-000000000001'', ''46600000-0000-4000-8000-000000000001'',
    app.current_user_id(), ''open'', 1, 5, ''damp'', ''Drying out'')', 1);
SELECT pg_temp.expect_error('UPDATE app.public_court_checkins SET wait_minutes = 0', '42501');

SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT FROM app.public_court_checkins', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status
  WHERE park_id = ''46500000-0000-4000-8000-000000000001''
    AND court_id = ''46600000-0000-4000-8000-000000000001''
    AND availability_status = ''open'' AND open_courts_estimate = 1 AND wait_minutes = 5
    AND surface_condition = ''damp'' AND notes = ''Drying out''
    AND checked_in_at = now() AND expires_at = now() + interval ''2 hours''', 1);
SELECT pg_temp.expect_rows('DELETE FROM app.public_court_checkins', 0);

SET LOCAL app.current_user_id = '46000000-0000-4000-8000-000000000002';
SELECT pg_temp.expect_rows('DELETE FROM app.public_court_checkins WHERE availability_status = ''open''', 1);
SELECT pg_temp.expect_rows('SELECT FROM app.public_park_live_status WHERE availability_status = ''open''', 0);

\echo 'PASS: public park directory, forced RLS, check-in role/privacy boundaries and live status TTL'

ROLLBACK;
