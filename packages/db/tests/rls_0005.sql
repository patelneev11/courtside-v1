BEGIN;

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

INSERT INTO app.users (id, email) VALUES ('50000000-0000-4000-8000-000000000001', 'elo-default@example.test');
INSERT INTO app.user_roles (user_id, role) VALUES ('50000000-0000-4000-8000-000000000001', 'player');
INSERT INTO app.player_profiles (user_id) VALUES ('50000000-0000-4000-8000-000000000001');

SET LOCAL ROLE courtside_service;

DO $$
DECLARE
  player constant uuid := '00000000-0000-4000-8000-000000000001';
  invalid_rating text;
BEGIN
  IF (SELECT courtside_rating FROM app.player_profiles
      WHERE user_id = '50000000-0000-4000-8000-000000000001') IS DISTINCT FROM 1500::double precision THEN
    RAISE EXCEPTION 'Player profile default rating changed';
  END IF;

  UPDATE app.player_profiles SET courtside_rating = -1 WHERE user_id = player;
  UPDATE app.rating_history SET rating_before = -1, rating_after = -1 WHERE player_id = player;
  IF (SELECT courtside_rating FROM app.player_profiles WHERE user_id = player) IS DISTINCT FROM -1
    OR (SELECT courtside_rating FROM app.partner_preferences WHERE player_id = player) IS DISTINCT FROM -1
    OR (SELECT rating_before FROM app.rating_history WHERE player_id = player) IS DISTINCT FROM -1
    OR (SELECT rating_after FROM app.rating_history WHERE player_id = player) IS DISTINCT FROM -1 THEN
    RAISE EXCEPTION 'Negative Elo was not persisted or propagated';
  END IF;

  UPDATE app.player_profiles SET courtside_rating = 1516.123456789 WHERE user_id = player;
  UPDATE app.rating_history SET rating_before = 1500.876543219, rating_after = 1516.123456789
    WHERE player_id = player;

  PERFORM pg_temp.expect_error(format(
    'UPDATE app.player_profiles SET courtside_rating = NULL WHERE user_id = %L', player), '23502');
  PERFORM pg_temp.expect_error(format(
    'UPDATE app.rating_history SET rating_before = NULL WHERE player_id = %L', player), '23502');
  PERFORM pg_temp.expect_error(format(
    'UPDATE app.rating_history SET rating_after = NULL WHERE player_id = %L', player), '23502');

  FOREACH invalid_rating IN ARRAY ARRAY['NaN', 'Infinity', '-Infinity', '-10001', '10001'] LOOP
    PERFORM pg_temp.expect_error(format(
      'UPDATE app.player_profiles SET courtside_rating = %L WHERE user_id = %L', invalid_rating, player), '23514');
    PERFORM pg_temp.expect_error(format(
      'UPDATE app.rating_history SET rating_before = %L WHERE player_id = %L', invalid_rating, player), '23514');
    PERFORM pg_temp.expect_error(format(
      'UPDATE app.rating_history SET rating_after = %L WHERE player_id = %L', invalid_rating, player), '23514');
  END LOOP;
END;
$$;

RESET ROLE;
-- Test the constraint directly; the trigger would otherwise replace the supplied rating.
ALTER TABLE app.partner_preferences DISABLE TRIGGER partner_preferences_rating;
SET LOCAL ROLE courtside_service;

DO $$
DECLARE
  invalid_rating text;
BEGIN
  FOREACH invalid_rating IN ARRAY ARRAY['NaN', 'Infinity', '-Infinity', '-10001', '10001'] LOOP
    PERFORM pg_temp.expect_error(format(
      'UPDATE app.partner_preferences SET courtside_rating = %L WHERE player_id = %L',
      invalid_rating, '00000000-0000-4000-8000-000000000001'), '23514');
  END LOOP;
END;
$$;

RESET ROLE;
ALTER TABLE app.partner_preferences ENABLE TRIGGER partner_preferences_rating;

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';

DO $$
BEGIN
  IF (SELECT courtside_rating FROM app.player_profiles) IS DISTINCT FROM 1516.123456789::double precision
    OR (SELECT courtside_rating FROM app.partner_preferences) IS DISTINCT FROM 1516.123456789::double precision
    OR (SELECT rating_before FROM app.rating_history) IS DISTINCT FROM 1500.876543219::double precision
    OR (SELECT rating_after FROM app.rating_history) IS DISTINCT FROM 1516.123456789::double precision THEN
    RAISE EXCEPTION 'Full-precision Elo was not persisted, propagated, or owner-scoped';
  END IF;

  DELETE FROM app.partner_preferences WHERE player_id = app.current_user_id();
  PERFORM pg_temp.expect_error('INSERT INTO app.partner_preferences (player_id, city, state, courtside_rating)
    VALUES (app.current_user_id(), ''Arlington Heights'', ''IL'', 3000)', '42501');
  INSERT INTO app.partner_preferences (player_id, city, state) VALUES (app.current_user_id(), 'Arlington Heights', 'IL');
  IF (SELECT courtside_rating FROM app.partner_preferences) IS DISTINCT FROM 1516.123456789::double precision THEN
    RAISE EXCEPTION 'Partner preference insert did not copy full-precision Elo';
  END IF;

  PERFORM pg_temp.expect_error('UPDATE app.player_profiles SET courtside_rating = 3000', '42501');
  PERFORM pg_temp.expect_error('UPDATE app.partner_preferences SET courtside_rating = 3000', '42501');
  PERFORM pg_temp.expect_error('UPDATE app.rating_history SET rating_after = 3000', '42501');
  PERFORM pg_temp.expect_error('INSERT INTO app.player_profiles (user_id, courtside_rating)
    VALUES (app.current_user_id(), 3000) ON CONFLICT DO NOTHING', '42501');
  PERFORM pg_temp.expect_error('INSERT INTO app.rating_history
    (player_id, match_id, algorithm_version, rating_before, rating_after, rated_matches, confidence)
    VALUES (app.current_user_id(), ''30400000-0000-4000-8000-000000000001'', ''test-elo'', 1500, 1532, 1, ''provisional'')', '42501');
END;
$$;

SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000002';

DO $$
DECLARE
  other_player constant uuid := '00000000-0000-4000-8000-000000000001';
BEGIN
  IF NOT EXISTS (SELECT FROM app.player_profiles WHERE user_id = app.current_user_id())
    OR NOT EXISTS (SELECT FROM app.partner_preferences WHERE player_id = app.current_user_id())
    OR NOT EXISTS (SELECT FROM app.rating_history WHERE player_id = app.current_user_id()) THEN
    RAISE EXCEPTION 'Second player could not read their own Elo';
  END IF;
  IF EXISTS (SELECT FROM app.player_profiles WHERE user_id = other_player)
    OR EXISTS (SELECT FROM app.partner_preferences WHERE player_id = other_player)
    OR EXISTS (SELECT FROM app.rating_history WHERE player_id = other_player) THEN
    RAISE EXCEPTION 'Second player could read another player''s Elo';
  END IF;
  UPDATE app.player_profiles SET display_name = 'Not the owner' WHERE user_id = other_player;
  IF FOUND THEN
    RAISE EXCEPTION 'Second player could update another player''s profile';
  END IF;
  UPDATE app.partner_preferences SET city = 'Chicago' WHERE player_id = other_player;
  IF FOUND THEN
    RAISE EXCEPTION 'Second player could update another player''s partner preferences';
  END IF;
  PERFORM pg_temp.expect_error(format(
    'UPDATE app.rating_history SET rating_after = 3000 WHERE player_id = %L', other_player), '42501');
END;
$$;

SET LOCAL app.current_user_id = '';
SET LOCAL request.jwt.claim.sub = '';

DO $$
BEGIN
  IF EXISTS (SELECT FROM app.player_profiles)
    OR EXISTS (SELECT FROM app.partner_preferences)
    OR EXISTS (SELECT FROM app.rating_history) THEN
    RAISE EXCEPTION 'Unauthenticated request could read Elo';
  END IF;
END;
$$;

SET LOCAL ROLE courtside_auth;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';

DO $$
DECLARE
  target record;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('player_profiles', 'courtside_rating'),
    ('partner_preferences', 'courtside_rating'),
    ('rating_history', 'rating_after')
  ) AS t(table_name, rating_column)
  LOOP
    PERFORM pg_temp.expect_error(format('SELECT %I FROM app.%I', target.rating_column, target.table_name), '42501');
    PERFORM pg_temp.expect_error(format('INSERT INTO app.%I DEFAULT VALUES', target.table_name), '42501');
    PERFORM pg_temp.expect_error(format('UPDATE app.%I SET %I = 1500 WHERE false', target.table_name, target.rating_column), '42501');
    PERFORM pg_temp.expect_error(format('DELETE FROM app.%I WHERE false', target.table_name), '42501');
  END LOOP;
END;
$$;

ROLLBACK;
\echo 'PASS: 0005 preserves full-precision Elo, partner rating synchronization, defaults, NOT NULL and RLS'
\echo 'PASS: 0005 persists and propagates negative Elo within the rollback-safe range'
\echo 'PASS: 0005 rejects non-finite and out-of-range Elo on all four columns'
\echo 'PASS: 0005 preserves cross-user isolation, rating insert restrictions and auth role denials'
