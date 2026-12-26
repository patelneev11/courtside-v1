BEGIN;

DO $$
DECLARE
  relation text;
  expected integer;
  actual integer;
BEGIN
  FOR relation, expected IN
    SELECT * FROM (VALUES ('users',5), ('user_roles',5), ('accounts',4), ('sessions',4),
      ('verification_tokens',1), ('player_profiles',2), ('coach_profiles',2)) AS fixtures(name, rows)
  LOOP
    IF NOT EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'app' AND c.relname = relation AND c.relrowsecurity AND c.relforcerowsecurity
    ) THEN
      RAISE EXCEPTION 'RLS is not enabled and forced on %', relation;
    END IF;
    EXECUTE format('SELECT count(*) FROM app.%I', relation) INTO actual;
    IF actual <> expected THEN
      RAISE EXCEPTION 'Expected % fixture rows in %, got %', expected, relation, actual;
    END IF;
  END LOOP;
  IF EXISTS (
    SELECT FROM pg_roles WHERE rolname IN ('courtside_app', 'courtside_auth', 'courtside_service')
      AND (rolsuper OR rolbypassrls OR rolcanlogin OR rolcreaterole OR rolcreatedb)
  ) OR pg_has_role('courtside_app', 'courtside_auth', 'MEMBER')
    OR pg_has_role('courtside_app', 'courtside_service', 'MEMBER')
    OR pg_has_role('courtside_service', 'courtside_auth', 'MEMBER') THEN
    RAISE EXCEPTION 'Runtime roles must not own elevated database privileges';
  END IF;
END;
$$;
\echo 'PASS: all seven tables force RLS; seed counts and runtime role isolation'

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

CREATE FUNCTION pg_temp.expect_denied(statement text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE statement;
  RAISE EXCEPTION 'Expected insufficient privilege: %', statement;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN;
END;
$$;

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '';
SET LOCAL request.jwt.claim.sub = '';

DO $$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['users','user_roles','accounts','sessions','player_profiles','coach_profiles'] LOOP
    PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.%I', relation), 0);
  END LOOP;
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_directory', 0);
  PERFORM pg_temp.expect_denied('INSERT INTO app.users (email) VALUES (''anon@example.test'')');
  PERFORM pg_temp.expect_denied(
    'INSERT INTO app.user_roles (user_id, role) VALUES (''00000000-0000-4000-8000-000000000001'', ''admin'')');
  PERFORM pg_temp.expect_denied(
    'INSERT INTO app.sessions (session_token, user_id, expires)
     VALUES (''anon-session'', ''00000000-0000-4000-8000-000000000001'', now())');
  PERFORM pg_temp.expect_denied(
    'INSERT INTO app.accounts (user_id, type, provider, provider_account_id)
     VALUES (''00000000-0000-4000-8000-000000000001'', ''oidc'', ''seed-provider'', ''anon'')');
  PERFORM pg_temp.expect_denied(
    'INSERT INTO app.player_profiles (user_id) VALUES (''00000000-0000-4000-8000-000000000001'')');
  PERFORM pg_temp.expect_denied(
    'INSERT INTO app.coach_profiles (user_id) VALUES (''00000000-0000-4000-8000-000000000003'')');
  PERFORM pg_temp.expect_rows('UPDATE app.users SET name = ''blocked''', 0);
  PERFORM pg_temp.expect_denied('UPDATE app.user_roles SET role = ''admin''');
  PERFORM pg_temp.expect_denied('UPDATE app.accounts SET scope = ''blocked''');
  PERFORM pg_temp.expect_denied('UPDATE app.sessions SET expires = now()');
  PERFORM pg_temp.expect_rows('UPDATE app.player_profiles SET display_name = ''blocked''', 0);
  PERFORM pg_temp.expect_rows('UPDATE app.coach_profiles SET display_name = ''blocked''', 0);
  PERFORM pg_temp.expect_denied('DELETE FROM app.users');
  PERFORM pg_temp.expect_denied('DELETE FROM app.user_roles');
  PERFORM pg_temp.expect_rows('DELETE FROM app.accounts', 0);
  PERFORM pg_temp.expect_rows('DELETE FROM app.sessions', 0);
  PERFORM pg_temp.expect_denied('DELETE FROM app.player_profiles');
  PERFORM pg_temp.expect_denied('DELETE FROM app.coach_profiles');
  PERFORM pg_temp.expect_denied('SELECT 1 FROM app.verification_tokens');
  PERFORM pg_temp.expect_denied('INSERT INTO app.verification_tokens VALUES (''anon'', ''anon'', now())');
  PERFORM pg_temp.expect_denied('UPDATE app.verification_tokens SET expires = now()');
  PERFORM pg_temp.expect_denied('DELETE FROM app.verification_tokens');
END;
$$;
\echo 'PASS: unauthenticated reads and writes are denied'

SET LOCAL request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.users WHERE email = ''morgan@example.test''', 1);
END;
$$;

SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';
DO $$
DECLARE
  own constant uuid := '00000000-0000-4000-8000-000000000001';
  other constant uuid := '00000000-0000-4000-8000-000000000002';
  published constant uuid := '00000000-0000-4000-8000-000000000003';
  draft constant uuid := '00000000-0000-4000-8000-000000000004';
  relation text;
BEGIN
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.users WHERE id = %L', own), 1);
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.users WHERE id = %L', other), 0);
  FOREACH relation IN ARRAY ARRAY['user_roles','accounts','sessions','player_profiles'] LOOP
    PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.%I WHERE user_id = %L', relation, own), 1);
    PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.%I WHERE user_id = %L', relation, other), 0);
  END LOOP;

  PERFORM pg_temp.expect_rows(format('UPDATE app.users SET name = ''Taylor B.'' WHERE id = %L', own), 1);
  PERFORM pg_temp.expect_rows(format(
    'UPDATE app.player_profiles SET display_name = ''Taylor Brooks'' WHERE user_id = %L', own), 1);
  PERFORM pg_temp.expect_denied(format(
    'UPDATE app.accounts SET scope = ''profile'' WHERE user_id = %L', own));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.accounts (user_id, type, provider, provider_account_id)
     VALUES (%L, ''oidc'', ''seed-provider'', ''own-extra'')', own));
  PERFORM pg_temp.expect_denied('SELECT password_hash FROM app.users');
  PERFORM pg_temp.expect_denied('SELECT refresh_token FROM app.accounts');
  PERFORM pg_temp.expect_denied('SELECT access_token FROM app.accounts');
  PERFORM pg_temp.expect_denied('SELECT id_token FROM app.accounts');
  PERFORM pg_temp.expect_denied('SELECT session_state FROM app.accounts');
  PERFORM pg_temp.expect_denied('SELECT session_token FROM app.sessions');
  PERFORM pg_temp.expect_rows(format('SELECT provider, provider_account_id FROM app.accounts WHERE user_id = %L', own), 1);
  PERFORM pg_temp.expect_rows('DELETE FROM app.accounts WHERE provider_account_id = ''seed-taylor''', 1);
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.accounts WHERE user_id = %L', own), 0);
  PERFORM pg_temp.expect_rows(format('DELETE FROM app.sessions WHERE user_id = %L', own), 1);

  PERFORM pg_temp.expect_denied('INSERT INTO app.users (email) VALUES (''other@example.test'')');
  PERFORM pg_temp.expect_rows(format('UPDATE app.users SET name = ''blocked'' WHERE id = %L', other), 0);
  PERFORM pg_temp.expect_denied(format('DELETE FROM app.users WHERE id = %L', other));
  PERFORM pg_temp.expect_denied(format('INSERT INTO app.user_roles VALUES (%L, ''admin'')', other));
  PERFORM pg_temp.expect_denied(format('UPDATE app.user_roles SET role = ''admin'' WHERE user_id = %L', other));
  PERFORM pg_temp.expect_denied(format('DELETE FROM app.user_roles WHERE user_id = %L', other));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.accounts (user_id, type, provider, provider_account_id)
     VALUES (%L, ''oidc'', ''seed-provider'', ''other-extra'')', other));
  PERFORM pg_temp.expect_denied(format('UPDATE app.accounts SET user_id = %L WHERE user_id = %L', other, own));
  PERFORM pg_temp.expect_denied(format('UPDATE app.accounts SET scope = ''blocked'' WHERE user_id = %L', other));
  PERFORM pg_temp.expect_rows(format('DELETE FROM app.accounts WHERE user_id = %L', other), 0);
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.sessions (session_token, user_id, expires) VALUES (''other-extra'', %L, now())', other));
  PERFORM pg_temp.expect_denied(format('UPDATE app.sessions SET expires = now() WHERE user_id = %L', other));
  PERFORM pg_temp.expect_rows(format('DELETE FROM app.sessions WHERE user_id = %L', other), 0);
  PERFORM pg_temp.expect_denied(format('INSERT INTO app.player_profiles (user_id) VALUES (%L)', other));
  PERFORM pg_temp.expect_rows(format(
    'UPDATE app.player_profiles SET display_name = ''blocked'' WHERE user_id = %L', other), 0);
  PERFORM pg_temp.expect_denied(format('DELETE FROM app.player_profiles WHERE user_id = %L', other));

  PERFORM pg_temp.expect_rows(format('SELECT display_name FROM app.coach_profiles WHERE user_id = %L', draft), 0);
  PERFORM pg_temp.expect_denied(format('INSERT INTO app.coach_profiles (user_id) VALUES (%L)', draft));
  PERFORM pg_temp.expect_denied(format('INSERT INTO app.coach_profiles (user_id, is_public) VALUES (%L, false)', own));
  PERFORM pg_temp.expect_rows(format(
    'SELECT display_name, home_zip, subscription_tier FROM app.coach_profiles WHERE user_id = %L', published), 0);
  PERFORM pg_temp.expect_rows(format('SELECT display_name FROM app.coach_directory WHERE user_id = %L', published), 1);
  PERFORM pg_temp.expect_rows(format('SELECT display_name FROM app.coach_directory WHERE user_id = %L', draft), 0);
  PERFORM pg_temp.expect_denied(format(
    'SELECT stripe_connect_account_id FROM app.coach_profiles WHERE user_id = %L', published));
  PERFORM pg_temp.expect_rows(format(
    'UPDATE app.coach_profiles SET display_name = ''blocked'' WHERE user_id IN (%L, %L)', draft, published), 0);
  PERFORM pg_temp.expect_rows(format(
    'UPDATE app.coach_profiles SET home_zip = ''60004'' WHERE user_id IN (%L, %L)', draft, published), 0);
  PERFORM pg_temp.expect_denied(format('DELETE FROM app.coach_profiles WHERE user_id IN (%L, %L)', draft, published));

  PERFORM pg_temp.expect_denied(format('INSERT INTO app.user_roles VALUES (%L, ''admin'')', own));
  PERFORM pg_temp.expect_denied('UPDATE app.users SET is_minor = true');
  PERFORM pg_temp.expect_denied('UPDATE app.player_profiles SET subscription_tier = ''grand_slam''');
  PERFORM pg_temp.expect_denied('UPDATE app.player_profiles SET courtside_rating = 2000');
  PERFORM pg_temp.expect_denied('SELECT 1 FROM app.verification_tokens');
  PERFORM pg_temp.expect_denied('INSERT INTO app.verification_tokens VALUES (''player'', ''player'', now())');
  PERFORM pg_temp.expect_denied('UPDATE app.verification_tokens SET expires = now()');
  PERFORM pg_temp.expect_denied('DELETE FROM app.verification_tokens');
  PERFORM pg_temp.expect_denied(format('DELETE FROM app.player_profiles WHERE user_id = %L', own));
END;
$$;
\echo 'PASS: player owns their rows, cannot alter roles or tiers, and sees only published coach directory data'
\echo 'PASS: request role cannot read password hashes, OAuth secrets, or session tokens; own account metadata and unlink still work'

SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000004';
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT display_name FROM app.coach_profiles WHERE NOT is_public', 1);
  PERFORM pg_temp.expect_rows('SELECT home_zip, subscription_tier FROM app.coach_profiles
    WHERE user_id = app.current_user_id() AND home_zip = ''60193'' AND subscription_tier = ''starter_coach''', 1);
  PERFORM pg_temp.expect_denied('INSERT INTO app.player_profiles (user_id) VALUES (app.current_user_id())');
  PERFORM pg_temp.expect_rows('UPDATE app.coach_profiles SET bio = ''Updated draft'' WHERE NOT is_public', 1);
  PERFORM pg_temp.expect_denied('UPDATE app.coach_profiles SET subscription_tier = ''tour_pro_coach''');
  PERFORM pg_temp.expect_denied('DELETE FROM app.coach_profiles WHERE user_id = app.current_user_id()');
  PERFORM pg_temp.expect_rows('UPDATE app.coach_profiles SET is_public = true WHERE user_id = app.current_user_id()', 1);
END;
$$;
\echo 'PASS: coach can read and update their own unpublished profile'
\echo 'PASS: players and coaches cannot delete their own profiles'
\echo 'PASS: each profile insert requires its matching role'

RESET ROLE;
DELETE FROM app.player_profiles WHERE user_id = '00000000-0000-4000-8000-000000000001';
DELETE FROM app.coach_profiles WHERE user_id = '00000000-0000-4000-8000-000000000004';

SET LOCAL ROLE courtside_app;
DO $$
DECLARE
  own constant uuid := '00000000-0000-4000-8000-000000000001';
BEGIN
  PERFORM pg_temp.expect_rows('INSERT INTO app.coach_profiles (user_id, home_zip)
    VALUES (app.current_user_id(), ''60193'') RETURNING home_zip', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_profiles
    WHERE user_id = app.current_user_id() AND home_zip = ''60193''', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.coach_profiles SET home_zip = ''60194''
    WHERE user_id = app.current_user_id()', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_profiles
    WHERE user_id = app.current_user_id() AND home_zip = ''60194''', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.coach_profiles SET is_public = true WHERE user_id = app.current_user_id()', 1);
  PERFORM set_config('app.current_user_id', own::text, true);
  PERFORM pg_temp.expect_rows(format('INSERT INTO app.player_profiles (user_id) VALUES (%L)', own), 1);
END;
$$;
\echo 'PASS: players and coaches can create their own profiles'
\echo 'PASS: coaches can set and update their own home ZIP'

SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000005';
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.users WHERE id = app.current_user_id() AND is_minor', 1);
  PERFORM pg_temp.expect_denied('INSERT INTO app.coach_profiles (user_id, is_public)
    VALUES (app.current_user_id(), true)');
  PERFORM pg_temp.expect_rows('INSERT INTO app.coach_profiles (user_id, is_public)
    VALUES (app.current_user_id(), false)', 1);
  PERFORM pg_temp.expect_denied('UPDATE app.coach_profiles SET is_public = true
    WHERE user_id = app.current_user_id()');
  PERFORM pg_temp.expect_rows('UPDATE app.coach_profiles SET bio = ''Private draft''
    WHERE user_id = app.current_user_id() AND NOT is_public', 1);
END;
$$;
\echo 'PASS: minors can save draft coach profiles but cannot publish them on insert or update'

SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';
DO $$
DECLARE
  statement text;
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_directory
    WHERE user_id = ''00000000-0000-4000-8000-000000000004''', 1);
  FOREACH statement IN ARRAY ARRAY[
    'UPDATE app.player_profiles SET self_reported_utr = 0.99',
    'UPDATE app.player_profiles SET self_reported_utr = 16.51',
    'UPDATE app.player_profiles SET self_reported_ntrp = 0.9',
    'UPDATE app.player_profiles SET self_reported_ntrp = 7.1'
  ] LOOP
    BEGIN
      EXECUTE statement;
      RAISE EXCEPTION 'Expected check_violation: %', statement;
    EXCEPTION WHEN check_violation THEN
      NULL;
    END;
  END LOOP;
  PERFORM pg_temp.expect_rows('UPDATE app.player_profiles SET self_reported_utr = 1.00, self_reported_ntrp = 7.0', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.player_profiles SET self_reported_utr = 16.50, self_reported_ntrp = 1.0', 1);
END;
$$;
\echo 'PASS: player profile UTR and NTRP bounds are enforced'

SET LOCAL ROLE courtside_service;
DO $$
DECLARE
  player constant uuid := '00000000-0000-4000-8000-000000000001';
  coach constant uuid := '00000000-0000-4000-8000-000000000004';
BEGIN
  PERFORM pg_temp.expect_rows(format(
    'UPDATE app.player_profiles SET courtside_rating = 1400, rating_confidence = ''established'',
      subscription_tier = ''masters'' WHERE user_id = %L', player), 1);
  PERFORM pg_temp.expect_rows(format(
    'UPDATE app.coach_profiles SET subscription_tier = ''tour_pro_coach'',
      stripe_connect_account_id = ''fixture-connect-id'' WHERE user_id = %L', coach), 1);
  PERFORM pg_temp.expect_rows(format('INSERT INTO app.user_roles (user_id, role) VALUES (%L, ''coach'')', player), 1);
  PERFORM pg_temp.expect_rows(format('DELETE FROM app.user_roles WHERE user_id = %L AND role = ''player''', player), 1);
  PERFORM pg_temp.expect_rows(format('DELETE FROM app.user_roles WHERE user_id = %L AND role = ''coach''', coach), 1);
  PERFORM pg_temp.expect_denied('UPDATE app.player_profiles SET display_name = ''Blocked''');
  PERFORM pg_temp.expect_denied('SELECT password_hash FROM app.users');
  PERFORM pg_temp.expect_denied('SELECT refresh_token FROM app.accounts');
  PERFORM pg_temp.expect_denied('SELECT session_token FROM app.sessions');
END;
$$;
\echo 'PASS: service role updates protected profile fields and manages role grants without Auth.js credentials'

SET LOCAL ROLE courtside_app;
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_directory
    WHERE user_id = ''00000000-0000-4000-8000-000000000004''', 0);
  PERFORM pg_temp.expect_denied('UPDATE app.player_profiles SET display_name = ''Blocked''
    WHERE user_id = app.current_user_id()');
  PERFORM set_config('app.current_user_id', '00000000-0000-4000-8000-000000000004', true);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_profiles WHERE user_id = app.current_user_id() AND is_public', 1);
  PERFORM pg_temp.expect_denied('UPDATE app.coach_profiles SET display_name = ''Blocked''
    WHERE user_id = app.current_user_id()');
END;
$$;
\echo 'PASS: each profile update requires its matching role'
\echo 'PASS: revoking a coach role removes the published profile from the directory'

SET LOCAL ROLE courtside_auth;
SET LOCAL app.current_user_id = '';
SET LOCAL request.jwt.claim.sub = '';

DO $$
DECLARE
  signup_id uuid;
BEGIN
  BEGIN
    INSERT INTO app.users (email) VALUES ('TAYLOR@EXAMPLE.TEST');
    RAISE EXCEPTION 'Expected case-insensitive email uniqueness';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
  INSERT INTO app.users (email) VALUES ('new-player@example.test') RETURNING id INTO signup_id;
  PERFORM pg_temp.expect_rows(format('INSERT INTO app.user_roles (user_id, role) VALUES (%L, ''player'')', signup_id), 1);
  PERFORM pg_temp.expect_denied(format('INSERT INTO app.user_roles (user_id, role) VALUES (%L, ''admin'')', signup_id));
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.accounts (user_id, type, provider, provider_account_id, refresh_token)
     VALUES (%L, ''oidc'', ''seed-provider'', ''new-player'', ''fixture-refresh-token'')', signup_id), 1);
  PERFORM pg_temp.expect_rows('UPDATE app.accounts SET access_token = ''fixture-access-token'', id_token = ''fixture-id-token''
    WHERE provider_account_id = ''new-player''', 1);
  PERFORM pg_temp.expect_rows('SELECT refresh_token, access_token, id_token FROM app.accounts
    WHERE provider_account_id = ''new-player''', 1);
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.sessions (session_token, user_id, expires) VALUES (''new-session'', %L, now())', signup_id), 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.sessions WHERE session_token = ''new-session''', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.sessions SET expires = now() + interval ''7 days''
    WHERE session_token = ''new-session''', 1);
  PERFORM pg_temp.expect_rows('INSERT INTO app.verification_tokens VALUES
    (''new-player@example.test'', ''new-verification'', now() + interval ''1 day'')', 1);
  PERFORM pg_temp.expect_rows('DELETE FROM app.verification_tokens
    WHERE identifier = ''new-player@example.test'' AND token = ''new-verification''', 1);
  PERFORM pg_temp.expect_denied('SELECT 1 FROM app.player_profiles');
  PERFORM pg_temp.expect_denied('SELECT 1 FROM app.coach_profiles');
  PERFORM pg_temp.expect_rows('DELETE FROM app.users WHERE email = ''new-player@example.test''', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.sessions WHERE session_token = ''new-session''', 0);
  PERFORM pg_temp.expect_rows('UPDATE app.users SET is_minor = true WHERE email = ''jordan@example.test''', 1);
END;
$$;
\echo 'PASS: Auth.js role can provision users, manage OAuth tokens, resolve and renew sessions, and consume verification tokens'
\echo 'PASS: user email uniqueness ignores case'

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_directory
    WHERE user_id = ''00000000-0000-4000-8000-000000000003''', 0);
END;
$$;
\echo 'PASS: flagging a published coach as a minor removes the profile from the directory'

ROLLBACK;
