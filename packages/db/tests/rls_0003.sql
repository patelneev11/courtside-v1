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

CREATE FUNCTION pg_temp.expect_denied(statement text) RETURNS void
LANGUAGE sql AS $$ SELECT pg_temp.expect_error(statement, '42501') $$;

-- Table name, fixture rows.
CREATE TEMP TABLE fixtures (name text, rows integer);
INSERT INTO fixtures VALUES ('leagues',1), ('seasons',1), ('divisions',2), ('enrollments',2),
  ('weekly_pairings',1), ('matches',2), ('match_score_confirmations',1), ('match_schedule_proposals',0), ('standings',2),
  ('playoff_brackets',1), ('playoff_bracket_matches',1), ('gauntlet_runs',1), ('gauntlet_posts',1),
  ('gauntlet_entries',1), ('partner_preferences',2), ('partner_suggestions',1), ('partner_requests',1),
  ('rating_history',2), ('honor_ratings',1), ('honor_scores',2), ('blocks',1), ('reports',1),
  ('session_logs',1), ('session_health_metrics',1), ('club_memberships',2), ('follows',2),
  ('feed_posts',4), ('kudos',1), ('feed_comments',1), ('challenges',1), ('challenge_participants',1),
  ('leaderboard_settings',1), ('court_leaderboard_entries',1), ('consent_records',2),
  ('connected_apps',1), ('clips',1), ('ai_coach_jobs',1), ('clip_analyses',1), ('drills',1),
  ('workout_logs',1);
GRANT SELECT ON fixtures TO courtside_app, courtside_auth, courtside_service;

DO $$
DECLARE
  fixture record;
  unprotected text;
BEGIN
  SELECT string_agg(c.relname, ', ') INTO unprotected
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'app' AND c.relkind IN ('r', 'p') AND NOT (c.relrowsecurity AND c.relforcerowsecurity);
  IF unprotected IS NOT NULL THEN
    RAISE EXCEPTION 'RLS is not enabled and forced on %', unprotected;
  END IF;
  FOR fixture IN SELECT * FROM fixtures LOOP
    PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.%I', fixture.name), fixture.rows);
    IF has_table_privilege('courtside_service', 'app.' || fixture.name, 'DELETE, TRUNCATE, TRIGGER')
      OR has_table_privilege('courtside_app', 'app.' || fixture.name, 'TRUNCATE, TRIGGER') THEN
      RAISE EXCEPTION 'Unexpected runtime privileges on %', fixture.name;
    END IF;
    IF has_any_column_privilege('courtside_auth', 'app.' || fixture.name,
      'SELECT, INSERT, UPDATE, REFERENCES') OR has_table_privilege('courtside_auth', 'app.' || fixture.name, 'DELETE') THEN
      RAISE EXCEPTION 'Auth adapter has unexpected privileges on %', fixture.name;
    END IF;
  END LOOP;
  IF has_any_column_privilege('courtside_service', 'app.session_health_metrics', 'SELECT, INSERT, UPDATE') THEN
    RAISE EXCEPTION 'Service role must not access health metrics';
  END IF;
  IF has_schema_privilege('courtside_app', 'app_private', 'USAGE')
    OR has_schema_privilege('courtside_service', 'app_private', 'USAGE') THEN
    RAISE EXCEPTION 'Runtime roles must not call policy helpers directly';
  END IF;
  IF (SELECT courtside_rating FROM app.partner_preferences
      WHERE player_id = '00000000-0000-4000-8000-000000000001') <> 1400 THEN
    RAISE EXCEPTION 'Partner preferences must copy the Courtside rating';
  END IF;
END;
$$;
\echo 'PASS: every app table forces RLS; Phase 3-5 fixture counts and role privileges'

-- Two junior players for age separation.
INSERT INTO app.users (id, name, email, is_minor, age_screened_at) VALUES
  ('00000000-0000-4000-8000-000000000006', 'Junior One', 'junior1@example.test', true, now()),
  ('00000000-0000-4000-8000-000000000007', 'Junior Two', 'junior2@example.test', true, now()),
  ('00000000-0000-4000-8000-000000000008', 'Unscreened', 'unscreened@example.test', false, NULL);
INSERT INTO app.user_roles (user_id, role) VALUES
  ('00000000-0000-4000-8000-000000000008', 'player'),
  ('00000000-0000-4000-8000-000000000006', 'player'),
  ('00000000-0000-4000-8000-000000000007', 'player');
INSERT INTO app.player_profiles (user_id, display_name) VALUES
  ('00000000-0000-4000-8000-000000000006', 'Junior 1'),
  ('00000000-0000-4000-8000-000000000007', 'Junior 2');

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '';
SET LOCAL request.jwt.claim.sub = '';

DO $$
DECLARE
  relation text;
BEGIN
  FOR relation IN SELECT name FROM fixtures LOOP
    IF relation = 'honor_scores' THEN
      PERFORM pg_temp.expect_rows('SELECT player_id FROM app.honor_scores', 0);
    ELSIF relation IN ('gauntlet_posts', 'reports', 'feed_posts', 'feed_comments', 'clips', 'ai_coach_jobs') THEN
      PERFORM pg_temp.expect_rows(format('SELECT id FROM app.%I', relation), 0);
    ELSE
      PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.%I', relation), 0);
    END IF;
    PERFORM pg_temp.expect_denied(format('INSERT INTO app.%I DEFAULT VALUES', relation));
  END LOOP;
  PERFORM pg_temp.expect_denied('SELECT app_private.is_adult(''00000000-0000-4000-8000-000000000006'')');
  PERFORM pg_temp.expect_denied('SELECT app_private.is_blocked(''00000000-0000-4000-8000-000000000003'')');
END;
$$;
\echo 'PASS: unauthenticated requests see no Phase 3-5 rows and cannot write or probe helpers'

-- Taylor: owner of the health, location and AI data.
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';

DO $$
DECLARE
  me constant uuid := '00000000-0000-4000-8000-000000000001';
  other constant uuid := '00000000-0000-4000-8000-000000000002';
  junior constant uuid := '00000000-0000-4000-8000-000000000006';
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.leagues', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.divisions', 2);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.enrollments', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.standings', 2);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.playoff_bracket_matches', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.matches', 2);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.partner_preferences', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.partner_suggestions', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.rating_history', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.honor_ratings', 0);
  PERFORM pg_temp.expect_rows('SELECT player_id FROM app.honor_scores', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.blocks', 0);
  PERFORM pg_temp.expect_rows('SELECT id FROM app.reports', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.session_health_metrics', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_leaderboard_entries', 1);
  PERFORM pg_temp.expect_rows('SELECT id FROM app.clips', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.clip_analyses', 1);
  PERFORM pg_temp.expect_denied('SELECT storage_key FROM app.clips');
  PERFORM pg_temp.expect_denied('SELECT reserved_cost_microusd FROM app.ai_coach_jobs');
  PERFORM pg_temp.expect_denied('SELECT is_hidden FROM app.feed_posts');
  PERFORM pg_temp.expect_denied('UPDATE app.standings SET points = 100');
  PERFORM pg_temp.expect_denied('UPDATE app.matches SET winner_id = player_a_id');
  PERFORM pg_temp.expect_denied('UPDATE app.rating_history SET rating_after = 3000');
  PERFORM pg_temp.expect_denied('UPDATE app.session_logs SET is_flagged = false');
  PERFORM pg_temp.expect_denied('UPDATE app.partner_preferences SET courtside_rating = 3000');

  PERFORM pg_temp.expect_rows('UPDATE app.partner_preferences SET max_distance_miles = 20', 1);
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.follows (follower_id, followee_id) VALUES (%L, %L)', other, me));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.follows (follower_id, followee_id) VALUES (%L, %L)', me, junior));
  PERFORM pg_temp.expect_error(format(
    'INSERT INTO app.partner_requests (requester_id, recipient_id) VALUES (%L, %L)', me, junior), '23514');
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.gauntlet_entries (post_id, player_id)
     VALUES (''30800000-0000-4000-8000-000000000001'', %L)', me));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.enrollments (division_id, player_id)
     VALUES (''30200000-0000-4000-8000-000000000001'', %L)', other));
  PERFORM pg_temp.expect_denied(
    'INSERT INTO app.feed_posts (author_id, visibility, club_id)
     VALUES (''00000000-0000-4000-8000-000000000001'', ''club'', ''20000000-0000-4000-8000-000000000002'')');
  PERFORM pg_temp.expect_rows('UPDATE app.gauntlet_entries SET status = ''accepted''', 1);
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.honor_ratings (match_id, rater_id, ratee_id, score)
     VALUES (''30400000-0000-4000-8000-000000000001'', %L, %L, 4)', me, other), 1);
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.honor_ratings (match_id, rater_id, ratee_id, score)
     VALUES (''30400000-0000-4000-8000-000000000002'', %L, %L, 1)', me, other));
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.match_score_confirmations (match_id, reported_by, sets, winner_id)
     VALUES (''30400000-0000-4000-8000-000000000002'', %L, ''[[6,4],[6,4]]'', %L)', me, me), 1);
  PERFORM pg_temp.expect_denied(format(
    'UPDATE app.match_score_confirmations SET status = ''confirmed'', responded_by = %L,
     responded_at = now() WHERE status = ''pending''', me));
  PERFORM pg_temp.expect_rows('INSERT INTO app.session_logs (player_id, session_type, starts_at, ends_at)
    VALUES (''00000000-0000-4000-8000-000000000001'', ''practice'', now(), now() + interval ''1 hour'')', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.consent_records SET revoked_at = now() WHERE purpose = ''health_data''', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.consent_records SET revoked_at = now() WHERE purpose = ''health_data''', 0);
  PERFORM pg_temp.expect_denied('UPDATE app.session_health_metrics SET steps = 1');
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.session_logs (player_id, session_type, source, starts_at, ends_at)
     VALUES (%L, ''fitness'', ''health_connect'', now(), now() + interval ''1 hour'')', me));
  PERFORM pg_temp.expect_denied('UPDATE app.connected_apps SET scopes = ''{sleep}''');
  PERFORM pg_temp.expect_rows('UPDATE app.connected_apps SET status = ''revoked''', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.workout_logs SET notes = ''done''', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.drills SET completed_at = now()', 1);

  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.reports (reporter_id, target_type, target_id, reason) VALUES (%L, ''profile'', %L, ''spam'')',
    me, other), 1);
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.reports (reporter_id, target_type, target_id, reason) VALUES (%L, ''profile'', %L, ''spam'')',
    other, me));
  PERFORM pg_temp.expect_rows(format('INSERT INTO app.blocks (blocker_id, blocked_id) VALUES (%L, %L)', me, junior), 1);
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.blocks (blocker_id, blocked_id) VALUES (%L, %L)', other, me));
  PERFORM pg_temp.expect_rows('DELETE FROM app.blocks', 1);
  PERFORM pg_temp.expect_rows('DELETE FROM app.challenge_participants', 1);
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.challenge_participants (challenge_id, player_id)
     VALUES (''31500000-0000-4000-8000-000000000001'', %L)', me), 1);
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.challenge_participants (challenge_id, player_id)
     VALUES (''31500000-0000-4000-8000-000000000001'', %L)', other));
  PERFORM pg_temp.expect_denied('UPDATE app.challenge_participants SET progress = 100');
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.gauntlet_posts (author_id, kind, city, state, level_min, level_max, starts_at, ends_at)
     VALUES (%L, ''hitting'', ''Palatine'', ''IL'', 3, 4, now(), now() + interval ''1 hour'')', me), 1);
  PERFORM pg_temp.expect_rows('UPDATE app.gauntlet_posts SET status = ''cancelled'' WHERE kind = ''hitting''', 1);
  PERFORM pg_temp.expect_denied('UPDATE app.gauntlet_posts SET is_hidden = false');
  PERFORM pg_temp.expect_rows('DELETE FROM app.follows WHERE club_id IS NOT NULL', 1);
END;
$$;
\echo 'PASS: owner access, server-owned fields, consent revocation and adult-only contact'

-- Morgan: follower, opponent and independent score reporter.
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000002';

DO $$
DECLARE
  me constant uuid := '00000000-0000-4000-8000-000000000002';
BEGIN
  PERFORM pg_temp.expect_rows('SELECT id FROM app.feed_posts', 2);
  PERFORM pg_temp.expect_rows('SELECT id FROM app.feed_posts WHERE visibility IN (''only_me'', ''club'')', 0);
  PERFORM pg_temp.expect_rows('SELECT id FROM app.gauntlet_posts', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.partner_requests', 1);
  PERFORM pg_temp.expect_rows('SELECT player_id FROM app.honor_scores', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.session_logs', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.session_health_metrics', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.partner_preferences WHERE player_id <> app.current_user_id()', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.consent_records', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.connected_apps', 0);
  PERFORM pg_temp.expect_rows('SELECT id FROM app.clips', 0);
  PERFORM pg_temp.expect_rows('SELECT id FROM app.ai_coach_jobs', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.clip_analyses', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.drills', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.workout_logs', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.challenge_participants', 0);
  PERFORM pg_temp.expect_denied(format(
    'UPDATE app.match_score_confirmations SET status = ''confirmed'', responded_by = %L,
     responded_at = now() WHERE status = ''pending''', me));
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.match_score_confirmations (match_id, reported_by, sets, winner_id)
     VALUES (''30400000-0000-4000-8000-000000000002'', %L, ''[[6,4],[6,4]]'',
      ''00000000-0000-4000-8000-000000000001'')', me), 1);
  PERFORM pg_temp.expect_rows('UPDATE app.partner_requests SET status = ''accepted''', 1);
  PERFORM pg_temp.expect_rows('DELETE FROM app.feed_posts', 0);
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.kudos (post_id, user_id)
     VALUES (''31300000-0000-4000-8000-000000000004'', %L)', me), 1);
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.kudos (post_id, user_id)
     VALUES (''31300000-0000-4000-8000-000000000001'', %L)', me));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.feed_comments (post_id, author_id, body)
     VALUES (''31300000-0000-4000-8000-000000000003'', %L, ''hi'')', me));
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.blocks (blocker_id, blocked_id)
     VALUES (%L, ''00000000-0000-4000-8000-000000000001'')', me), 1);
  PERFORM pg_temp.expect_rows('SELECT id FROM app.feed_posts', 0);
  PERFORM pg_temp.expect_rows('SELECT id FROM app.gauntlet_posts', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.partner_requests WHERE recipient_id = app.current_user_id()', 0);
END;
$$;

SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';

DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.blocks', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.partner_suggestions', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.kudos WHERE user_id <> app.current_user_id()', 0);
  PERFORM pg_temp.expect_rows('SELECT id FROM app.feed_comments', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_leaderboard_entries', 0);
  PERFORM pg_temp.expect_denied('INSERT INTO app.follows (follower_id, followee_id)
    VALUES (''00000000-0000-4000-8000-000000000001'', ''00000000-0000-4000-8000-000000000002'')');
END;
$$;
\echo 'PASS: feed audiences, score confirmation and blocking in both directions'

-- Jordan: club member who follows nobody.
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000003';

DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT id FROM app.feed_posts', 2);
  PERFORM pg_temp.expect_rows('SELECT id FROM app.feed_posts WHERE visibility = ''followers''', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.enrollments', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.standings', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.playoff_brackets', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.matches', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.match_score_confirmations', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.gauntlet_entries', 0);
END;
$$;
\echo 'PASS: non-participants see no matches, standings, brackets or follower-only posts'

SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000006';

DO $$
DECLARE
  me constant uuid := '00000000-0000-4000-8000-000000000006';
  adult constant uuid := '00000000-0000-4000-8000-000000000001';
BEGIN
  PERFORM pg_temp.expect_rows('SELECT id FROM app.gauntlet_posts', 0);
  PERFORM pg_temp.expect_rows('SELECT player_id FROM app.honor_scores', 0);
  PERFORM pg_temp.expect_error(format(
    'INSERT INTO app.partner_preferences (player_id, city, state) VALUES (%L, ''Palatine'', ''IL'')', me), '23514');
  PERFORM pg_temp.expect_error(format(
    'INSERT INTO app.gauntlet_posts (author_id, kind, city, state, level_min, level_max, starts_at, ends_at)
     VALUES (%L, ''casual'', ''Palatine'', ''IL'', 3, 3, now(), now() + interval ''1 hour'')', me), '23514');
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.follows (follower_id, followee_id) VALUES (%L, %L)', me, adult));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.follows (follower_id, club_id) VALUES (%L, ''20000000-0000-4000-8000-000000000001'')', me));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.consent_records (user_id, purpose, policy_version) VALUES (%L, ''health_data'', ''1'')', me));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.leaderboard_settings (player_id, is_visible) VALUES (%L, true)', me));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.kudos (post_id, user_id) VALUES (''31300000-0000-4000-8000-000000000004'', %L)', me));
  PERFORM pg_temp.expect_error(format(
    'INSERT INTO app.enrollments (division_id, player_id)
     VALUES (''30200000-0000-4000-8000-000000000001'', %L)', me), '23514');
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.enrollments (division_id, player_id)
     VALUES (''30200000-0000-4000-8000-000000000002'', %L)', me), 1);
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.feed_posts (author_id, visibility) VALUES (%L, ''public'')', me), 1);
  PERFORM pg_temp.expect_rows('SELECT id FROM app.feed_posts WHERE author_id = app.current_user_id()
    AND visibility = ''only_me''', 1);
END;
$$;
\echo 'PASS: minors are private by default and limited to junior divisions'

SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000008';

DO $$
DECLARE
  me constant uuid := '00000000-0000-4000-8000-000000000008';
  division text;
BEGIN
  PERFORM pg_temp.expect_rows('SELECT id FROM app.gauntlet_posts', 0);
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.follows (follower_id, club_id) VALUES (%L, ''20000000-0000-4000-8000-000000000001'')', me));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.consent_records (user_id, purpose, policy_version) VALUES (%L, ''health_data'', ''1'')', me));
  FOREACH division IN ARRAY ARRAY['30200000-0000-4000-8000-000000000001', '30200000-0000-4000-8000-000000000002']
  LOOP
    PERFORM pg_temp.expect_error(format(
      'INSERT INTO app.enrollments (division_id, player_id) VALUES (%L, %L)', division, me), '23514');
  END LOOP;
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.feed_posts (author_id, visibility) VALUES (%L, ''public'')', me), 1);
  PERFORM pg_temp.expect_rows('SELECT id FROM app.feed_posts WHERE author_id = app.current_user_id()
    AND visibility = ''only_me''', 1);
END;
$$;
\echo 'PASS: unscreened users get no adult or junior access'

SET LOCAL ROLE courtside_auth;

DO $$
DECLARE
  relation text;
BEGIN
  FOR relation IN SELECT name FROM fixtures LOOP
    PERFORM pg_temp.expect_denied(format('SELECT 1 FROM app.%I', relation));
    PERFORM pg_temp.expect_denied(format('INSERT INTO app.%I DEFAULT VALUES', relation));
  END LOOP;
END;
$$;
\echo 'PASS: Auth.js role has no access to any Phase 3-5 table'

SET LOCAL ROLE courtside_service;
SET LOCAL app.current_user_id = '';

DO $$
DECLARE
  adult constant uuid := '00000000-0000-4000-8000-000000000001';
  other_adult constant uuid := '00000000-0000-4000-8000-000000000002';
  junior constant uuid := '00000000-0000-4000-8000-000000000006';
  other_junior constant uuid := '00000000-0000-4000-8000-000000000007';
  junior_match constant text :=
    'INSERT INTO app.matches (source, division_id, player_a_id, player_b_id)
     VALUES (''league'', ''30200000-0000-4000-8000-000000000002'', %L, %L)';
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.partner_preferences', 2);
  PERFORM pg_temp.expect_denied('SELECT 1 FROM app.session_health_metrics');
  PERFORM pg_temp.expect_denied('DELETE FROM app.matches');
  PERFORM pg_temp.expect_denied('INSERT INTO app.blocks (blocker_id, blocked_id) VALUES (gen_random_uuid(), gen_random_uuid())');
  PERFORM pg_temp.expect_rows(format(junior_match, junior, other_junior), 1);
  -- Week 1 already pairs adult (side A) with other_adult (side B).
  PERFORM pg_temp.expect_error(format(
    'INSERT INTO app.weekly_pairings (division_id, week_number, player_a_id, player_b_id,
       window_starts_at, window_ends_at)
     VALUES (''30200000-0000-4000-8000-000000000001'', 1, %L, %L, now(), now() + interval ''7 days'')',
    other_adult, '00000000-0000-4000-8000-000000000003'), '23505');
  PERFORM pg_temp.expect_error(format(
    'INSERT INTO app.weekly_pairings (division_id, week_number, player_a_id, player_b_id,
       window_starts_at, window_ends_at)
     VALUES (''30200000-0000-4000-8000-000000000001'', 1, %L, %L, now(), now() + interval ''7 days'')',
    '00000000-0000-4000-8000-000000000003', adult), '23505');
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.weekly_pairings (division_id, week_number, player_a_id, player_b_id,
       window_starts_at, window_ends_at)
     VALUES (''30200000-0000-4000-8000-000000000001'', 2, %L, %L, now(), now() + interval ''7 days'')',
    other_adult, adult), 1);
  PERFORM pg_temp.expect_error(
    'UPDATE app.weekly_pairings SET week_number = 1 WHERE week_number = 2', '23505');
  PERFORM pg_temp.expect_error(format(junior_match, adult, junior), '23514');
  PERFORM pg_temp.expect_error(format(
    'INSERT INTO app.matches (source, player_a_id, player_b_id) VALUES (''casual'', %L, %L)', adult, junior), '23514');
  PERFORM pg_temp.expect_error(format(
    'INSERT INTO app.partner_suggestions (player_id, candidate_id, score, expires_at)
     VALUES (%L, %L, 1, now())', adult, junior), '23514');
  PERFORM pg_temp.expect_rows('UPDATE app.standings SET points = points + 1', 2);
  PERFORM pg_temp.expect_rows('UPDATE app.session_logs SET is_flagged = true WHERE source = ''manual''', 1);
  PERFORM pg_temp.expect_rows(format(
    'UPDATE app.player_profiles SET courtside_rating = 1512 WHERE user_id = %L', other_adult), 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.partner_preferences WHERE courtside_rating = 1512', 1);
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.court_leaderboard_entries (club_id, time_window, period_start, player_id, rank)
     VALUES (''20000000-0000-4000-8000-000000000001'', ''week'', ''2030-06-03'', %L, 1)', adult));
  -- Health consent was revoked above; video consent is still active.
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.clips (id, user_id, storage_key, content_type, size_bytes, status)
     VALUES (''31600000-0000-4000-8000-000000000002'', %L, ''pilot/clips/second.mp4'', ''video/mp4'', 1, ''ready'')',
    adult), 1);
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.ai_coach_jobs (user_id, kind, clip_id, idempotency_key, deadline_at)
     VALUES (%L, ''clip_analysis'', ''31600000-0000-4000-8000-000000000002'', ''job-2'', now() + interval ''2 minutes'')',
    adult), 1);
  PERFORM pg_temp.expect_error(format(
    'INSERT INTO app.ai_coach_jobs (user_id, kind, clip_id, idempotency_key, deadline_at)
     VALUES (%L, ''clip_analysis'', ''31600000-0000-4000-8000-000000000002'', ''other-key'', now() + interval ''2 minutes'')',
    adult), '23505');
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.clips (user_id, storage_key, content_type, size_bytes)
     VALUES (%L, ''no-consent'', ''video/mp4'', 1)', other_adult));
END;
$$;
\echo 'PASS: service role obeys age separation, leaderboard opt-in, consent and has no health access'

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';

DO $$
BEGIN
  PERFORM pg_temp.expect_rows('UPDATE app.consent_records SET revoked_at = now() WHERE revoked_at IS NULL', 1);
END;
$$;

SET LOCAL ROLE courtside_service;

DO $$
BEGIN
  PERFORM pg_temp.expect_denied(
    'INSERT INTO app.clip_analyses (job_id, clip_id, user_id, summary, hud)
     SELECT id, clip_id, user_id, ''late result'', ''{}'' FROM app.ai_coach_jobs WHERE idempotency_key = ''job-2''');
END;
$$;

SET LOCAL ROLE courtside_app;

DO $$
BEGIN
  PERFORM pg_temp.expect_rows(
    'SELECT 1 WHERE app.delete_clip(''31600000-0000-4000-8000-000000000001'')', 1);
  PERFORM pg_temp.expect_rows(
    'SELECT 1 WHERE app.delete_clip(''31600000-0000-4000-8000-000000000002'')', 1);
  PERFORM pg_temp.expect_denied('UPDATE app.clips SET status = ''ready''');
  PERFORM pg_temp.expect_rows('SELECT id FROM app.clips', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.clip_analyses', 0);
  PERFORM pg_temp.expect_rows('SELECT id FROM app.ai_coach_jobs', 0);
END;
$$;
\echo 'PASS: revoked video consent blocks late results and deleted clips hide their analyses'

RESET ROLE;

DO $$
DECLARE
  survivor constant uuid := '00000000-0000-4000-8000-000000000001';
  -- Accounts with financial records are anonymized rather than deleted, so this one has none.
  leaver constant uuid := '00000000-0000-4000-8000-000000000009';
  division constant uuid := '30200000-0000-4000-8000-000000000001';
  league_match constant uuid := '30400000-0000-4000-8000-000000000009';
  pairing constant uuid := '30300000-0000-4000-8000-000000000009';
BEGIN
  INSERT INTO app.users (id, name, email, is_minor, age_screened_at)
    VALUES (leaver, 'Leaver', 'leaver@example.test', false, now());
  INSERT INTO app.weekly_pairings (id, division_id, week_number, player_a_id, player_b_id,
    window_starts_at, window_ends_at)
    VALUES (pairing, division, 3, survivor, leaver, now(), now() + interval '7 days');
  INSERT INTO app.matches (id, source, division_id, pairing_id, player_a_id, player_b_id, status,
    winner_id, confirmed_at)
    VALUES (league_match, 'league', division, pairing, survivor, leaver, 'confirmed', leaver, now());
  INSERT INTO app.match_score_confirmations (match_id, reported_by, sets, winner_id, status,
    responded_by, responded_at)
    VALUES (league_match, survivor, '[[4,6],[4,6]]', leaver, 'confirmed', leaver, now());
  INSERT INTO app.rating_history (player_id, match_id, algorithm_version, rating_before, rating_after,
    rated_matches, confidence)
    VALUES (survivor, league_match, 'elo-v1', 1400, 1390, 2, 'provisional');
  INSERT INTO app.playoff_bracket_matches (bracket_id, round, slot, player_a_id, player_b_id)
    VALUES ('30600000-0000-4000-8000-000000000001', 2, 1, leaver, survivor);
  UPDATE app.enrollments SET partner_id = leaver WHERE player_id = survivor AND division_id = division;
  INSERT INTO app.matches (id, source, player_a_id, player_b_id, status)
    VALUES ('30400000-0000-4000-8000-000000000010', 'casual', survivor, leaver, 'awaiting_confirmation');
  INSERT INTO app.match_score_confirmations (match_id, reported_by, sets, winner_id)
    VALUES ('30400000-0000-4000-8000-000000000010', survivor, '[[4,6],[4,6]]', leaver);
  -- A survivor whose age group has since changed must not block the deletion.
  UPDATE app.users SET is_minor = true WHERE id = survivor;
  DELETE FROM app.users WHERE id = leaver;
  UPDATE app.users SET is_minor = false WHERE id = survivor;

  PERFORM pg_temp.expect_rows(format(
    'SELECT 1 FROM app.matches WHERE id = %L AND player_a_id = %L AND player_b_id IS NULL
     AND status = ''confirmed'' AND winner_id = %L', league_match, survivor, leaver), 1);
  PERFORM pg_temp.expect_rows(format(
    'SELECT 1 FROM app.rating_history WHERE player_id = %L AND match_id = %L', survivor, league_match), 1);
  PERFORM pg_temp.expect_rows(format(
    'SELECT 1 FROM app.match_score_confirmations WHERE match_id = %L AND reported_by = %L
     AND winner_id = %L AND responded_by IS NULL', league_match, survivor, leaver), 1);
  PERFORM pg_temp.expect_rows(format(
    'SELECT 1 FROM app.match_score_confirmations WHERE status = ''pending'' AND winner_id = %L', leaver), 1);
  PERFORM pg_temp.expect_rows(format(
    'SELECT 1 FROM app.weekly_pairings WHERE id = %L AND player_b_id IS NULL', pairing), 1);
  PERFORM pg_temp.expect_rows(format(
    'SELECT 1 FROM app.enrollments WHERE player_id = %L AND partner_id IS NULL
     AND division_id = ''30200000-0000-4000-8000-000000000001''', survivor), 1);
  PERFORM pg_temp.expect_rows(format(
    'SELECT 1 FROM app.playoff_bracket_matches WHERE player_b_id = %L AND player_a_id IS NULL', survivor), 1);
  PERFORM pg_temp.expect_error(format(
    'INSERT INTO app.matches (source, player_a_id) VALUES (''casual'', %L)', survivor), '23502');
END;
$$;

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';

DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.matches WHERE id = ''30400000-0000-4000-8000-000000000009''', 1);
  PERFORM pg_temp.expect_rows(
    'SELECT 1 FROM app.rating_history WHERE match_id = ''30400000-0000-4000-8000-000000000009''', 1);
END;
$$;
\echo 'PASS: deleting an account keeps the other player''s matches, ratings and bracket history'

-- Security and QA review regressions.
RESET ROLE;
INSERT INTO app.users (id, name, email, is_minor, age_screened_at) VALUES
  ('00000000-0000-4000-8000-00000000000a', 'Avery', 'avery@example.test', false, now()),
  ('00000000-0000-4000-8000-00000000000b', 'Blake', 'blake@example.test', false, now());
INSERT INTO app.user_roles (user_id, role) VALUES
  ('00000000-0000-4000-8000-00000000000a', 'player'), ('00000000-0000-4000-8000-00000000000b', 'player');
INSERT INTO app.matches (id, source, player_a_id, player_b_id) VALUES
  ('40000000-0000-4000-8000-000000000001', 'casual',
   '00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b');

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-00000000000a';
INSERT INTO app.consent_records (user_id, purpose, policy_version) VALUES
  ('00000000-0000-4000-8000-00000000000a', 'video_analysis', '1'),
  ('00000000-0000-4000-8000-00000000000a', 'health_data', '1');
INSERT INTO app.session_logs (player_id, session_type, source, external_id, starts_at, ends_at) VALUES
  ('00000000-0000-4000-8000-00000000000a', 'fitness',
   'apple_health', 'x', now(), now() + interval '1 hour');

SET LOCAL ROLE courtside_service;
INSERT INTO app.clips (id, user_id, storage_key, content_type, size_bytes, status) VALUES
  ('40000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-00000000000a', 'a.mp4', 'video/mp4', 1, 'ready'),
  ('40000000-0000-4000-8000-000000000008', '00000000-0000-4000-8000-00000000000a', 'b.mp4', 'video/mp4', 1, 'ready');
INSERT INTO app.ai_coach_jobs (id, user_id, kind, clip_id, idempotency_key, deadline_at, reserved_cost_microusd)
  SELECT id::uuid, '00000000-0000-4000-8000-00000000000a', 'clip_analysis',
    clip_id::uuid, id, now() + interval '1 hour', 7
  FROM (VALUES
    ('40000000-0000-4000-8000-000000000004', '40000000-0000-4000-8000-000000000003'),
    ('40000000-0000-4000-8000-000000000005', '40000000-0000-4000-8000-000000000008')
  ) AS jobs(id, clip_id);
INSERT INTO app.clip_analyses (job_id, clip_id, user_id, summary, hud) VALUES
  ('40000000-0000-4000-8000-000000000004', '40000000-0000-4000-8000-000000000003',
   '00000000-0000-4000-8000-00000000000a', 'ok', '{}');
INSERT INTO app.drills (user_id, job_id, title, instructions) VALUES
  ('00000000-0000-4000-8000-00000000000a', '40000000-0000-4000-8000-000000000004', 'd', 'd');

DO $$
DECLARE
  job constant uuid := '40000000-0000-4000-8000-000000000005';
BEGIN
  PERFORM pg_temp.expect_denied('UPDATE app.clip_analyses SET summary = ''x''');
  PERFORM pg_temp.expect_denied('UPDATE app.ai_coach_jobs SET clip_id = NULL');
  PERFORM pg_temp.expect_denied('UPDATE app.clips SET consent_id = NULL');
  -- The analysis must name the job's own clip.
  PERFORM pg_temp.expect_error(format(
    'INSERT INTO app.clip_analyses (job_id, clip_id, user_id, summary, hud)
     VALUES (%L, ''31600000-0000-4000-8000-000000000001'', ''00000000-0000-4000-8000-00000000000a'', ''x'', ''{}'')',
    job), '42501');
  PERFORM pg_temp.expect_error(
    'SELECT app.purge_clip(''40000000-0000-4000-8000-000000000003'')', '23514');
  PERFORM pg_temp.expect_error(
    'SELECT app.purge_ai_coach_job(''40000000-0000-4000-8000-000000000004'')', '23514');
  UPDATE app.clips SET expires_at = now() - interval '1 second'
    WHERE id IN ('40000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000008');
  PERFORM pg_temp.expect_denied(format('UPDATE app.ai_coach_jobs SET status = ''succeeded'' WHERE id = %L', job));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.clip_analyses (job_id, clip_id, user_id, summary, hud)
     SELECT id, clip_id, user_id, ''late'', ''{}'' FROM app.ai_coach_jobs WHERE id = %L', job));
END;
$$;

SET LOCAL ROLE courtside_app;
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.clip_analyses', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.drills', 0);
END;
$$;

SET LOCAL ROLE courtside_service;
UPDATE app.clips SET expires_at = NULL
WHERE id IN ('40000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000008');

SET LOCAL ROLE courtside_app;
DO $$
DECLARE
  me constant uuid := '00000000-0000-4000-8000-00000000000a';
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.clip_analyses', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.consent_records SET revoked_at = now() WHERE revoked_at IS NULL', 2);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.clip_analyses', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.drills', 0);
  PERFORM pg_temp.expect_denied('UPDATE app.session_logs SET ends_at = ends_at + interval ''1 minute''');
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.consent_records (user_id, purpose, policy_version) VALUES (%L, ''video_analysis'', ''2'')', me), 1);
  -- A new grant does not revive work from the old one.
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.clip_analyses', 0);
  -- Feed posts are private unless the author chooses otherwise.
  PERFORM pg_temp.expect_rows(format('INSERT INTO app.feed_posts (author_id) VALUES (%L)', me), 1);
  PERFORM pg_temp.expect_rows(
    'SELECT 1 FROM app.feed_posts WHERE author_id = app.current_user_id() AND visibility = ''only_me''', 1);
END;
$$;

SET LOCAL ROLE courtside_service;
DO $$
BEGIN
  PERFORM pg_temp.expect_denied(
    'UPDATE app.consent_records SET revoked_at = NULL WHERE user_id = ''00000000-0000-4000-8000-00000000000a''');
  PERFORM pg_temp.expect_denied(
    'UPDATE app.ai_coach_jobs SET status = ''running'' WHERE id = ''40000000-0000-4000-8000-000000000005''');
  PERFORM pg_temp.expect_denied(
    'INSERT INTO app.consent_records (user_id, purpose, policy_version)
     VALUES (''00000000-0000-4000-8000-000000000006'', ''calendar'', ''1'')');
  PERFORM pg_temp.expect_denied(
    'INSERT INTO app.consent_records (user_id, purpose, policy_version)
     VALUES (''00000000-0000-4000-8000-000000000008'', ''calendar'', ''1'')');
  PERFORM pg_temp.expect_error(
    'UPDATE app.divisions SET is_junior = true WHERE id = ''30200000-0000-4000-8000-000000000001''', '23514');
END;
$$;

-- Clip deletion and purge.
SET LOCAL ROLE courtside_app;
DO $$
BEGIN
  PERFORM pg_temp.expect_rows(
    'SELECT 1 WHERE app.delete_ai_coach_job(''40000000-0000-4000-8000-000000000005'')', 1);
  PERFORM pg_temp.expect_rows(
    'SELECT id FROM app.ai_coach_jobs WHERE id = ''40000000-0000-4000-8000-000000000005''', 0);
  PERFORM pg_temp.expect_rows(
    'SELECT 1 WHERE app.delete_clip(''40000000-0000-4000-8000-000000000003'')', 1);
  PERFORM pg_temp.expect_rows(
    'SELECT id FROM app.ai_coach_jobs WHERE id = ''40000000-0000-4000-8000-000000000004''', 0);
  PERFORM pg_temp.expect_rows(
    'SELECT 1 WHERE app.delete_clip(''31600000-0000-4000-8000-000000000001'')', 0);
  PERFORM pg_temp.expect_rows(
    'SELECT 1 WHERE app.delete_ai_coach_job(''31700000-0000-4000-8000-000000000001'')', 0);
  PERFORM pg_temp.expect_denied('SELECT app.purge_clip(''40000000-0000-4000-8000-000000000003'')');
END;
$$;

SET LOCAL ROLE courtside_service;
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.clips WHERE deleted_at IS NOT NULL AND purged_at IS NULL
    AND id = ''40000000-0000-4000-8000-000000000003''', 1);
  PERFORM app.purge_clip('40000000-0000-4000-8000-000000000003');
  PERFORM app.purge_ai_coach_job('40000000-0000-4000-8000-000000000005');
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.clips WHERE storage_key IS NULL AND purged_at IS NOT NULL
    AND id = ''40000000-0000-4000-8000-000000000003''', 1);
  PERFORM pg_temp.expect_rows(
    'SELECT 1 FROM app.clip_analyses WHERE user_id = ''00000000-0000-4000-8000-00000000000a''', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.drills WHERE user_id = ''00000000-0000-4000-8000-00000000000a''', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.ai_coach_jobs WHERE user_id = ''00000000-0000-4000-8000-00000000000a''
    AND reserved_cost_microusd = 7 AND purged_at IS NOT NULL AND status = ''failed''', 2);
END;
$$;

-- A removed clip row keeps the job accounting.
RESET ROLE;
DELETE FROM app.clips
WHERE id IN ('40000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000008');
SELECT pg_temp.expect_rows('SELECT 1 FROM app.ai_coach_jobs WHERE clip_id IS NULL AND reserved_cost_microusd = 7', 2);

-- Schedule proposals and independent score reports.
SET LOCAL ROLE courtside_app;
DO $$
DECLARE
  me constant uuid := '00000000-0000-4000-8000-00000000000a';
  game constant uuid := '40000000-0000-4000-8000-000000000001';
  propose text;
BEGIN
  propose := format('INSERT INTO app.match_schedule_proposals (match_id, proposed_by, starts_at, ends_at)
    VALUES (%L, %L, now(), now() + interval ''1 hour'')', game, me);
  PERFORM pg_temp.expect_rows(propose, 1);
  PERFORM pg_temp.expect_rows(propose, 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.match_schedule_proposals WHERE status = ''pending''', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.match_schedule_proposals WHERE status = ''replaced''', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.match_schedule_proposals SET status = ''accepted''', 0);
  PERFORM pg_temp.expect_rows(format('INSERT INTO app.match_score_confirmations (match_id, reported_by, sets, winner_id)
    VALUES (%L, %L, ''[[6,4],[6,4]]'', %L)', game, me, me), 1);
END;
$$;

SET LOCAL app.current_user_id = '00000000-0000-4000-8000-00000000000b';
DO $$
DECLARE
  me constant uuid := '00000000-0000-4000-8000-00000000000b';
  report text;
BEGIN
  report := format('INSERT INTO app.match_score_confirmations (match_id, reported_by, sets, winner_id)
    VALUES (''40000000-0000-4000-8000-000000000001'', %L, ''[[4,6],[4,6]]'', %L)', me, me);
  PERFORM pg_temp.expect_rows(report, 1);
  PERFORM pg_temp.expect_error(report, '23505');
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.match_score_confirmations', 2);
  PERFORM pg_temp.expect_rows(
    'UPDATE app.match_schedule_proposals SET status = ''accepted'' WHERE status = ''replaced''', 0);
  PERFORM pg_temp.expect_rows(
    'UPDATE app.match_schedule_proposals SET status = ''accepted'' WHERE status = ''pending''', 1);
  PERFORM pg_temp.expect_rows(
    'SELECT 1 FROM app.matches m JOIN app.match_schedule_proposals p ON p.match_id = m.id
     WHERE p.status = ''accepted'' AND m.status = ''scheduled''
       AND (m.scheduled_starts_at, m.scheduled_ends_at) = (p.starts_at, p.ends_at)', 1);
END;
$$;

-- Blocks hide shared records from both sides.
RESET ROLE;
INSERT INTO app.partner_requests (requester_id, recipient_id) VALUES
  ('00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b');
INSERT INTO app.weekly_pairings (division_id, week_number, player_a_id, player_b_id, window_starts_at, window_ends_at)
  VALUES ('30200000-0000-4000-8000-000000000001', 4, '00000000-0000-4000-8000-00000000000a',
    '00000000-0000-4000-8000-00000000000b', now(), now() + interval '7 days');
INSERT INTO app.blocks (blocker_id, blocked_id) VALUES
  ('00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b');
SET LOCAL ROLE courtside_app;
DO $$
DECLARE
  viewer text;
BEGIN
  FOREACH viewer IN ARRAY ARRAY['00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b']
  LOOP
    PERFORM set_config('app.current_user_id', viewer, true);
    PERFORM pg_temp.expect_rows('SELECT 1 FROM app.matches', 0);
    PERFORM pg_temp.expect_rows('SELECT 1 FROM app.weekly_pairings', 0);
    PERFORM pg_temp.expect_rows('SELECT 1 FROM app.match_score_confirmations', 0);
    PERFORM pg_temp.expect_rows('SELECT 1 FROM app.match_schedule_proposals', 0);
    PERFORM pg_temp.expect_rows('SELECT 1 FROM app.partner_requests', 0);
    PERFORM pg_temp.expect_denied('UPDATE app.match_score_confirmations SET status = ''confirmed'',
      responded_by = app.current_user_id(), responded_at = now()');
  END LOOP;
END;
$$;

-- A host or author who is no longer an adult cannot run Gauntlet.
RESET ROLE;
INSERT INTO app.gauntlet_posts (id, author_id, kind, city, state, level_min, level_max, starts_at, ends_at)
  VALUES ('40000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-00000000000a', 'casual',
    'Palatine', 'IL', 3.0, 4.0, now(), now() + interval '1 hour');
INSERT INTO app.gauntlet_entries (post_id, player_id) VALUES
  ('40000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-000000000001');
UPDATE app.users SET is_minor = true WHERE id = '00000000-0000-4000-8000-00000000000a';
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-00000000000a';
DO $$
BEGIN
  PERFORM pg_temp.expect_denied('UPDATE app.gauntlet_entries SET status = ''accepted''
    WHERE post_id = ''40000000-0000-4000-8000-000000000006''');
  PERFORM pg_temp.expect_denied('UPDATE app.gauntlet_posts SET note = ''x''
    WHERE id = ''40000000-0000-4000-8000-000000000006''');
END;
$$;
RESET ROLE;
DO $$
BEGIN
  -- Avery still holds an unrevoked grant but is now a minor.
  IF app_private.has_consent('00000000-0000-4000-8000-00000000000a', 'video_analysis') THEN
    RAISE EXCEPTION 'A minor must not hold effective consent';
  END IF;
END;
$$;
RESET ROLE;
-- Deleting a clip row that still has analyses keeps its job.
DELETE FROM app.clips WHERE id = '31600000-0000-4000-8000-000000000001';
SELECT pg_temp.expect_rows('SELECT 1 FROM app.clip_analyses WHERE clip_id = ''31600000-0000-4000-8000-000000000001''', 0);
SELECT pg_temp.expect_rows('SELECT 1 FROM app.ai_coach_jobs
  WHERE id = ''31700000-0000-4000-8000-000000000001'' AND clip_id IS NULL', 1);
SELECT pg_temp.expect_error('INSERT INTO app.ai_coach_jobs (user_id, kind, idempotency_key, deadline_at)
  VALUES (''00000000-0000-4000-8000-000000000001'', ''clip_analysis'', ''no-clip'', now())', '23514');
\echo 'PASS: review regressions for consent, adults, divisions, blocks, purge, scheduling and scores'

-- A purged job accepts no late results, even from a writer that bypasses RLS.
DO $$
DECLARE
  job constant text := '''40000000-0000-4000-8000-000000000005''';
BEGIN
  PERFORM pg_temp.expect_denied(format('INSERT INTO app.drills (user_id, job_id, title, instructions)
    SELECT user_id, id, ''late'', ''late'' FROM app.ai_coach_jobs WHERE id = %s', job));
  PERFORM pg_temp.expect_denied(format('INSERT INTO app.workout_logs (user_id, job_id, title)
    SELECT user_id, id, ''late'' FROM app.ai_coach_jobs WHERE id = %s', job));
  PERFORM pg_temp.expect_denied(format('INSERT INTO app.clip_analyses (job_id, clip_id, user_id, summary, hud)
    VALUES (%s, gen_random_uuid(), ''00000000-0000-4000-8000-00000000000a'', ''late'', ''{}'')', job));
END;
$$;
\echo 'PASS: deleted and purged jobs reject late results'

-- A block does not freeze the owner's log of a shared match.
INSERT INTO app.users (id, name, email, is_minor, age_screened_at) VALUES
  ('00000000-0000-4000-8000-00000000000c', 'Casey', 'casey.review@example.test', false, now()),
  ('00000000-0000-4000-8000-00000000000d', 'Drew', 'drew.review@example.test', false, now());
INSERT INTO app.user_roles (user_id, role) VALUES
  ('00000000-0000-4000-8000-00000000000c', 'player'), ('00000000-0000-4000-8000-00000000000d', 'player');
INSERT INTO app.matches (id, source, player_a_id, player_b_id) VALUES
  ('40000000-0000-4000-8000-000000000007', 'casual',
   '00000000-0000-4000-8000-00000000000c', '00000000-0000-4000-8000-00000000000d');
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-00000000000c';
INSERT INTO app.session_logs (player_id, session_type, source, match_id, starts_at, ends_at) VALUES
  ('00000000-0000-4000-8000-00000000000c', 'match', 'manual', '40000000-0000-4000-8000-000000000007',
   now(), now() + interval '1 hour');
INSERT INTO app.blocks (blocker_id, blocked_id) VALUES
  ('00000000-0000-4000-8000-00000000000c', '00000000-0000-4000-8000-00000000000d');
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('UPDATE app.session_logs SET ends_at = ends_at + interval ''1 minute''', 1);
  PERFORM pg_temp.expect_denied(
    'UPDATE app.session_logs SET match_id = ''40000000-0000-4000-8000-000000000001''');
END;
$$;
RESET ROLE;
\echo 'PASS: blocked players can edit their own match log but not link to other matches'

-- A proposal cannot be accepted once its booking or match is no longer live.
INSERT INTO app.matches (id, source, player_a_id, player_b_id) VALUES
  ('40000000-0000-4000-8000-000000000008', 'casual',
   '00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-00000000000d');
INSERT INTO app.court_availability (id, club_id, court_id, starts_at, ends_at, price_cents) VALUES
  ('40000000-0000-4000-8000-000000000009', '20000000-0000-4000-8000-000000000001',
   '21000000-0000-4000-8000-000000000001', '2036-01-01 10:00Z', '2036-01-01 11:00Z', 0);
INSERT INTO app.court_bookings (id, player_id, club_id, court_id, availability_id, starts_at, ends_at, status)
  VALUES ('40000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-000000000003',
    '20000000-0000-4000-8000-000000000001', '21000000-0000-4000-8000-000000000001',
    '40000000-0000-4000-8000-000000000009', '2036-01-01 10:00Z', '2036-01-01 11:00Z', 'confirmed');
INSERT INTO app.match_schedule_proposals (match_id, proposed_by, starts_at, ends_at, booking_id) VALUES
  ('40000000-0000-4000-8000-000000000008', '00000000-0000-4000-8000-000000000003',
   '2036-01-01 10:00Z', '2036-01-01 11:00Z', '40000000-0000-4000-8000-00000000000a');

CREATE FUNCTION pg_temp.accept_as_opponent(allowed boolean) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  accept constant text := 'UPDATE app.match_schedule_proposals SET status = ''accepted''
    WHERE match_id = ''40000000-0000-4000-8000-000000000008''';
BEGIN
  SET LOCAL ROLE courtside_app;
  PERFORM set_config('app.current_user_id', '00000000-0000-4000-8000-00000000000d', true);
  IF allowed THEN
    PERFORM pg_temp.expect_rows(accept, 1);
  ELSE
    PERFORM pg_temp.expect_denied(accept);
  END IF;
  RESET ROLE;
END;
$$;

UPDATE app.matches SET status = 'awaiting_confirmation' WHERE id = '40000000-0000-4000-8000-000000000008';
SELECT pg_temp.accept_as_opponent(false);
UPDATE app.matches SET status = 'unscheduled' WHERE id = '40000000-0000-4000-8000-000000000008';
SAVEPOINT live_proposal;
SELECT pg_temp.accept_as_opponent(true);
SELECT pg_temp.expect_rows('SELECT 1 FROM app.matches
  WHERE id = ''40000000-0000-4000-8000-000000000008''
    AND court_booking_id = ''40000000-0000-4000-8000-00000000000a''', 1);
ROLLBACK TO SAVEPOINT live_proposal;
UPDATE app.court_bookings SET status = 'cancelled' WHERE id = '40000000-0000-4000-8000-00000000000a';
SELECT pg_temp.accept_as_opponent(false);
\echo 'PASS: schedule proposals need a live match and booking to be accepted'

ROLLBACK;
