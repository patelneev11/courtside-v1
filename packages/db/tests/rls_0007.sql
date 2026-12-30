BEGIN;

CREATE FUNCTION pg_temp.expect_error(statement text, expected text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE statement;
  RAISE EXCEPTION 'Expected SQLSTATE %: %', expected, statement;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE <> expected THEN RAISE; END IF;
END;
$$;

DO $$
BEGIN
  IF (SELECT count(*) FROM pg_class
    WHERE oid IN ('app.users'::regclass, 'app.accounts'::regclass, 'app.sessions'::regclass)
      AND relrowsecurity AND relforcerowsecurity) <> 3 THEN
    RAISE EXCEPTION 'Users, accounts and sessions must all force RLS';
  END IF;
END;
$$;

SET LOCAL ROLE courtside_auth;

DO $$
DECLARE
  owner_id uuid;
  other_id uuid;
  google_link uuid;
  other_google_link uuid;
  accepted_at timestamptz := now();
BEGIN
  IF EXISTS (SELECT FROM app.users WHERE terms_version IS NOT NULL OR accepted_terms_at IS NOT NULL)
      OR EXISTS (SELECT FROM app.sessions WHERE oauth_account_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Migration must not invent terms acceptance or session provenance for existing rows';
  END IF;

  INSERT INTO app.users (email, terms_version, accepted_terms_at)
    VALUES ('oauth-owner@example.test', '2026-12', accepted_at) RETURNING id INTO owner_id;
  INSERT INTO app.users (email) VALUES ('oauth-other@example.test') RETURNING id INTO other_id;

  IF NOT EXISTS (SELECT FROM app.users WHERE id = owner_id
        AND terms_version = '2026-12' AND accepted_terms_at = accepted_at)
      OR NOT EXISTS (SELECT FROM app.users WHERE id = other_id
        AND terms_version IS NULL AND accepted_terms_at IS NULL) THEN
    RAISE EXCEPTION 'Terms acceptance must persist only when supplied at registration';
  END IF;
  PERFORM pg_temp.expect_error(
    'INSERT INTO app.users (email, terms_version) VALUES (''test@example.test'', ''2026-12'')', '23514');
  PERFORM pg_temp.expect_error(
    'INSERT INTO app.users (email, accepted_terms_at) VALUES (''test@example.test'', now())', '23514');
  PERFORM pg_temp.expect_error(
    'INSERT INTO app.users (email, terms_version, accepted_terms_at) VALUES (''test@example.test'', '''', now())', '23514');
  PERFORM pg_temp.expect_error(
    'INSERT INTO app.users (email, terms_version, accepted_terms_at)
     VALUES (''test@example.test'', repeat(''x'', 65), now())', '23514');

  INSERT INTO app.accounts (user_id, type, provider, provider_account_id)
    VALUES (owner_id, 'oauth', 'google', 'rls-0007-owner') RETURNING id INTO google_link;
  INSERT INTO app.accounts (user_id, type, provider, provider_account_id)
    VALUES (other_id, 'oauth', 'google', 'rls-0007-other') RETURNING id INTO other_google_link;
  INSERT INTO app.sessions (session_token, user_id, expires, oauth_account_id) VALUES
    ('rls-0007-google-web', owner_id, now(), google_link),
    ('rls-0007-google-mobile', owner_id, now(), google_link),
    ('rls-0007-google-other', other_id, now(), other_google_link);
  INSERT INTO app.sessions (session_token, user_id, expires) VALUES
    ('rls-0007-password', owner_id, now()), ('rls-0007-device', owner_id, now());

  PERFORM pg_temp.expect_error(format(
    'INSERT INTO app.sessions (session_token, user_id, expires, oauth_account_id)
     VALUES (''rls-0007-foreign'', %L, now(), %L)', owner_id, other_google_link), '23503');

  PERFORM set_config('app.current_user_id', owner_id::text, true);
END;
$$;

SET LOCAL ROLE courtside_app;

DO $$
BEGIN
  PERFORM pg_temp.expect_error('SELECT terms_version, accepted_terms_at FROM app.users', '42501');
  PERFORM pg_temp.expect_error('UPDATE app.users SET accepted_terms_at = now()', '42501');
  PERFORM pg_temp.expect_error('SELECT oauth_account_id FROM app.sessions', '42501');
  PERFORM pg_temp.expect_error('UPDATE app.sessions SET oauth_account_id = NULL', '42501');
  PERFORM pg_temp.expect_error('UPDATE app.accounts SET provider = ''google''', '42501');
  PERFORM pg_temp.expect_error('DELETE FROM app.users', '42501');
END;
$$;

RESET ROLE;

-- Grant the otherwise denied operations within this test to check RLS independently of grants.
GRANT DELETE ON app.users TO courtside_app;
GRANT UPDATE (provider) ON app.accounts TO courtside_app;
GRANT UPDATE (expires) ON app.sessions TO courtside_app;

SET LOCAL ROLE courtside_app;
SELECT set_config('app.current_user_id', '00000000-0000-4000-8000-000000000000', true);

DO $$
DECLARE
  statement text;
  affected integer;
BEGIN
  FOREACH statement IN ARRAY ARRAY[
    'UPDATE app.users SET name = ''blocked''', 'DELETE FROM app.users',
    'UPDATE app.accounts SET provider = ''blocked''', 'DELETE FROM app.accounts',
    'UPDATE app.sessions SET expires = now()', 'DELETE FROM app.sessions'
  ] LOOP
    EXECUTE statement;
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF affected <> 0 THEN
      RAISE EXCEPTION 'Expected 0 rows, got %: %', affected, statement;
    END IF;
  END LOOP;
END;
$$;

SET LOCAL ROLE courtside_auth;

DO $$
BEGIN
  DELETE FROM app.accounts WHERE provider = 'google' AND provider_account_id = 'rls-0007-owner';
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected the Google account link to be deleted'; END IF;

  IF (SELECT array_agg(session_token ORDER BY session_token) FROM app.sessions
      WHERE session_token LIKE 'rls-0007-%')
      IS DISTINCT FROM ARRAY['rls-0007-device', 'rls-0007-google-other', 'rls-0007-password'] THEN
    RAISE EXCEPTION 'Unlink must revoke only the sessions issued through the removed link';
  END IF;
END;
$$;

\echo 'PASS: 0007 terms acceptance, owned OAuth provenance, selective revocation and RLS'
ROLLBACK;
