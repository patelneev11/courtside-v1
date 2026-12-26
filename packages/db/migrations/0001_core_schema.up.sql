BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'courtside_app') THEN
    CREATE ROLE courtside_app NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'courtside_auth') THEN
    CREATE ROLE courtside_auth NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'courtside_service') THEN
    CREATE ROLE courtside_service NOLOGIN NOINHERIT;
  END IF;
END;
$$;

CREATE SCHEMA app;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO courtside_app, courtside_auth, courtside_service;

CREATE FUNCTION app.current_user_id() RETURNS uuid
LANGUAGE sql STABLE
AS $$
  SELECT COALESCE(
    NULLIF(current_setting('app.current_user_id', true), '')::uuid,
    NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
  );
$$;

CREATE FUNCTION app.set_updated_at() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app.current_user_id(), app.set_updated_at() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_user_id() TO courtside_app;

CREATE TABLE app.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text,
  email text NOT NULL,
  email_verified timestamptz,
  image text,
  password_hash text,
  is_minor boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.user_roles (
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('player', 'coach', 'admin')),
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role)
);

CREATE TABLE app.accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  type text NOT NULL,
  provider text NOT NULL,
  provider_account_id text NOT NULL,
  refresh_token text,
  access_token text,
  expires_at integer,
  token_type text,
  scope text,
  id_token text,
  session_state text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_account_id)
);

CREATE TABLE app.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_token text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  expires timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.verification_tokens (
  identifier text NOT NULL,
  token text NOT NULL,
  expires timestamptz NOT NULL,
  PRIMARY KEY (identifier, token)
);

CREATE TABLE app.player_profiles (
  user_id uuid PRIMARY KEY REFERENCES app.users(id) ON DELETE CASCADE,
  display_name text,
  self_reported_utr numeric(4,2) CHECK (self_reported_utr BETWEEN 1.00 AND 16.50),
  self_reported_ntrp numeric(3,1) CHECK (self_reported_ntrp BETWEEN 1.0 AND 7.0),
  courtside_rating numeric(7,2) NOT NULL DEFAULT 1500.00,
  rating_confidence text NOT NULL DEFAULT 'provisional'
    CHECK (rating_confidence IN ('provisional', 'established')),
  dominant_hand text CHECK (dominant_hand IN ('right', 'left', 'ambidextrous')),
  backhand_style text CHECK (backhand_style IN ('one_handed', 'two_handed')),
  preferred_surface text CHECK (preferred_surface IN ('hard', 'clay', 'grass', 'indoor', 'any')),
  home_city text,
  home_state text,
  home_zip text,
  home_radius_miles smallint DEFAULT 15 CHECK (home_radius_miles BETWEEN 1 AND 100),
  subscription_tier text NOT NULL DEFAULT 'qualis'
    CHECK (subscription_tier IN ('qualis', 'masters', 'grand_slam')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.coach_profiles (
  user_id uuid PRIMARY KEY REFERENCES app.users(id) ON DELETE CASCADE,
  display_name text,
  bio text,
  certifications text[] NOT NULL DEFAULT '{}',
  playing_background text,
  hourly_rate_cents integer CHECK (hourly_rate_cents >= 0),
  home_city text,
  home_state text,
  home_zip text,
  is_public boolean NOT NULL DEFAULT false,
  subscription_tier text NOT NULL DEFAULT 'starter_coach'
    CHECK (subscription_tier IN ('starter_coach', 'tour_pro_coach')),
  stripe_connect_account_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX idx_users_email_lower ON app.users (lower(email)) WHERE email IS NOT NULL;
CREATE INDEX accounts_user_id_idx ON app.accounts (user_id);
CREATE INDEX sessions_user_id_idx ON app.sessions (user_id);
CREATE INDEX sessions_expires_idx ON app.sessions (expires);
CREATE INDEX verification_tokens_expires_idx ON app.verification_tokens (expires);
CREATE INDEX user_roles_role_idx ON app.user_roles (role);
CREATE INDEX player_profiles_city_rating_idx ON app.player_profiles (home_city, courtside_rating);
CREATE INDEX coach_profiles_public_city_idx ON app.coach_profiles (home_city) WHERE is_public;

CREATE TRIGGER users_set_updated_at BEFORE UPDATE ON app.users
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER accounts_set_updated_at BEFORE UPDATE ON app.accounts
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER player_profiles_set_updated_at BEFORE UPDATE ON app.player_profiles
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER coach_profiles_set_updated_at BEFORE UPDATE ON app.coach_profiles
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

DO $$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'users', 'user_roles', 'accounts', 'sessions', 'verification_tokens', 'player_profiles', 'coach_profiles'
  ] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', relation);
  END LOOP;
END;
$$;

GRANT SELECT (id, name, email, email_verified, image, is_minor, created_at, updated_at),
  UPDATE (name, image) ON app.users TO courtside_app;
GRANT SELECT ON app.user_roles TO courtside_app;
GRANT SELECT (id, user_id, type, provider, provider_account_id, expires_at, token_type, scope,
    created_at, updated_at),
  DELETE ON app.accounts TO courtside_app;
GRANT SELECT (id, user_id, expires, created_at), DELETE ON app.sessions TO courtside_app;
GRANT SELECT,
  INSERT (user_id, display_name, self_reported_utr, self_reported_ntrp, dominant_hand, backhand_style,
    preferred_surface, home_city, home_state, home_zip, home_radius_miles),
  UPDATE (display_name, self_reported_utr, self_reported_ntrp, dominant_hand, backhand_style,
    preferred_surface, home_city, home_state, home_zip, home_radius_miles)
  ON app.player_profiles TO courtside_app;
GRANT SELECT (user_id, display_name, bio, certifications, playing_background, hourly_rate_cents,
    home_city, home_state, home_zip, is_public, subscription_tier, created_at, updated_at),
  INSERT (user_id, display_name, bio, certifications, playing_background, hourly_rate_cents,
    home_city, home_state, home_zip, is_public),
  UPDATE (display_name, bio, certifications, playing_background, hourly_rate_cents,
    home_city, home_state, home_zip, is_public)
  ON app.coach_profiles TO courtside_app;

CREATE POLICY users_read_own ON app.users FOR SELECT TO courtside_app
  USING (id = app.current_user_id());
CREATE POLICY users_update_own ON app.users FOR UPDATE TO courtside_app
  USING (id = app.current_user_id()) WITH CHECK (id = app.current_user_id());
CREATE POLICY user_roles_read_own ON app.user_roles FOR SELECT TO courtside_app
  USING (user_id = app.current_user_id());
CREATE POLICY accounts_read_own ON app.accounts FOR SELECT TO courtside_app
  USING (user_id = app.current_user_id());
CREATE POLICY accounts_delete_own ON app.accounts FOR DELETE TO courtside_app
  USING (user_id = app.current_user_id());
CREATE POLICY sessions_read_own ON app.sessions FOR SELECT TO courtside_app
  USING (user_id = app.current_user_id());
CREATE POLICY sessions_delete_own ON app.sessions FOR DELETE TO courtside_app
  USING (user_id = app.current_user_id());
CREATE POLICY player_profiles_read_own ON app.player_profiles FOR SELECT TO courtside_app
  USING (user_id = app.current_user_id());
CREATE POLICY player_profiles_insert_own ON app.player_profiles FOR INSERT TO courtside_app
  WITH CHECK (
    user_id = app.current_user_id() AND EXISTS (
      SELECT FROM app.user_roles WHERE user_id = app.current_user_id() AND role = 'player'
    )
  );
CREATE POLICY player_profiles_update_own ON app.player_profiles FOR UPDATE TO courtside_app
  USING (user_id = app.current_user_id()) WITH CHECK (
    user_id = app.current_user_id() AND EXISTS (
      SELECT FROM app.user_roles WHERE user_id = app.current_user_id() AND role = 'player'
    )
  );
CREATE POLICY coach_profiles_read_own ON app.coach_profiles FOR SELECT TO courtside_app
  USING (user_id = app.current_user_id());
CREATE POLICY coach_profiles_insert_own ON app.coach_profiles FOR INSERT TO courtside_app
  WITH CHECK (
    user_id = app.current_user_id() AND EXISTS (
      SELECT FROM app.user_roles WHERE user_id = app.current_user_id() AND role = 'coach'
    )
    AND (NOT is_public OR EXISTS (
      SELECT FROM app.users WHERE id = app.current_user_id() AND NOT is_minor
    ))
  );
CREATE POLICY coach_profiles_update_own ON app.coach_profiles FOR UPDATE TO courtside_app
  USING (user_id = app.current_user_id()) WITH CHECK (
    user_id = app.current_user_id() AND EXISTS (
      SELECT FROM app.user_roles WHERE user_id = app.current_user_id() AND role = 'coach'
    )
    AND (NOT is_public OR EXISTS (
      SELECT FROM app.users WHERE id = app.current_user_id() AND NOT is_minor
    ))
  );
CREATE POLICY coach_profiles_read_directory ON app.coach_profiles FOR SELECT TO CURRENT_USER
  USING (is_public);
CREATE POLICY users_read_directory_adults ON app.users FOR SELECT TO CURRENT_USER
  USING (NOT is_minor);
CREATE POLICY user_roles_read_directory_coaches ON app.user_roles FOR SELECT TO CURRENT_USER
  USING (role = 'coach');

CREATE VIEW app.coach_directory WITH (security_barrier = true) AS
  SELECT cp.user_id, cp.display_name, cp.bio, cp.certifications, cp.playing_background,
    cp.hourly_rate_cents, cp.home_city, cp.home_state, cp.created_at, cp.updated_at
  FROM app.coach_profiles cp
  WHERE cp.is_public
    AND app.current_user_id() IS NOT NULL
    AND EXISTS (
      SELECT FROM app.user_roles r WHERE r.user_id = cp.user_id AND r.role = 'coach'
    )
    AND EXISTS (
      SELECT FROM app.users u WHERE u.id = cp.user_id AND NOT u.is_minor
    );

REVOKE ALL ON app.coach_directory FROM PUBLIC;
GRANT SELECT ON app.coach_directory TO courtside_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON app.users, app.accounts, app.sessions,
  app.verification_tokens TO courtside_auth;
GRANT SELECT, INSERT ON app.user_roles TO courtside_auth;

CREATE POLICY users_auth_adapter ON app.users FOR ALL TO courtside_auth
  USING (true) WITH CHECK (true);
CREATE POLICY accounts_auth_adapter ON app.accounts FOR ALL TO courtside_auth
  USING (true) WITH CHECK (true);
CREATE POLICY sessions_auth_adapter ON app.sessions FOR ALL TO courtside_auth
  USING (true) WITH CHECK (true);
CREATE POLICY verification_tokens_auth_adapter ON app.verification_tokens FOR ALL TO courtside_auth
  USING (true) WITH CHECK (true);
CREATE POLICY user_roles_auth_read ON app.user_roles FOR SELECT TO courtside_auth
  USING (true);
CREATE POLICY user_roles_auth_signup ON app.user_roles FOR INSERT TO courtside_auth
  WITH CHECK (role IN ('player', 'coach'));

GRANT SELECT (user_id, courtside_rating, rating_confidence, subscription_tier),
  UPDATE (courtside_rating, rating_confidence, subscription_tier)
  ON app.player_profiles TO courtside_service;
GRANT SELECT (user_id, subscription_tier, stripe_connect_account_id),
  UPDATE (subscription_tier, stripe_connect_account_id)
  ON app.coach_profiles TO courtside_service;
GRANT SELECT, INSERT, DELETE ON app.user_roles TO courtside_service;

CREATE POLICY player_profiles_service_read ON app.player_profiles FOR SELECT TO courtside_service
  USING (true);
CREATE POLICY player_profiles_service_update ON app.player_profiles FOR UPDATE TO courtside_service
  USING (true) WITH CHECK (true);
CREATE POLICY coach_profiles_service_read ON app.coach_profiles FOR SELECT TO courtside_service
  USING (true);
CREATE POLICY coach_profiles_service_update ON app.coach_profiles FOR UPDATE TO courtside_service
  USING (true) WITH CHECK (true);
CREATE POLICY user_roles_service_manage ON app.user_roles FOR ALL TO courtside_service
  USING (true) WITH CHECK (true);

COMMIT;
