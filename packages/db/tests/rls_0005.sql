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
  infinite_rating text;
BEGIN
  IF (SELECT courtside_rating FROM app.player_profiles
      WHERE user_id = '50000000-0000-4000-8000-000000000001') IS DISTINCT FROM 1500::double precision THEN
    RAISE EXCEPTION 'Player profile default rating changed';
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

  FOREACH infinite_rating IN ARRAY ARRAY['Infinity', '-Infinity'] LOOP
    PERFORM pg_temp.expect_error(format(
      'UPDATE app.player_profiles SET courtside_rating = %L WHERE user_id = %L', infinite_rating, player), '23514');
    PERFORM pg_temp.expect_error(format(
      'UPDATE app.rating_history SET rating_before = %L WHERE player_id = %L', infinite_rating, player), '23514');
    PERFORM pg_temp.expect_error(format(
      'UPDATE app.rating_history SET rating_after = %L WHERE player_id = %L', infinite_rating, player), '23514');
  END LOOP;
END;
$$;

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
  INSERT INTO app.partner_preferences (player_id, city, state) VALUES (app.current_user_id(), 'Arlington Heights', 'IL');
  IF (SELECT courtside_rating FROM app.partner_preferences) IS DISTINCT FROM 1516.123456789::double precision THEN
    RAISE EXCEPTION 'Partner preference insert did not copy full-precision Elo';
  END IF;

  PERFORM pg_temp.expect_error('UPDATE app.player_profiles SET courtside_rating = 3000', '42501');
  PERFORM pg_temp.expect_error('UPDATE app.partner_preferences SET courtside_rating = 3000', '42501');
  PERFORM pg_temp.expect_error('UPDATE app.rating_history SET rating_after = 3000', '42501');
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

ROLLBACK;
\echo 'PASS: 0005 preserves full-precision Elo, partner rating synchronization, defaults, NOT NULL and RLS'
\echo 'PASS: 0005 continues to reject positive and negative infinite Elo'
