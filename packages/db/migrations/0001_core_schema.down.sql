BEGIN;

REVOKE USAGE ON SCHEMA app FROM courtside_app, courtside_auth;
DROP TABLE app.coach_profiles, app.player_profiles, app.verification_tokens,
  app.sessions, app.accounts, app.user_roles, app.users;
DROP FUNCTION app.set_updated_at();
DROP FUNCTION app.current_user_id();
DROP SCHEMA app;

COMMIT;
