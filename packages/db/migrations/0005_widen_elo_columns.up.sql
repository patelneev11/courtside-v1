BEGIN;

DROP TRIGGER player_profiles_partner_rating ON app.player_profiles;

ALTER TABLE app.player_profiles
  ALTER COLUMN courtside_rating TYPE double precision;

ALTER TABLE app.partner_preferences
  ALTER COLUMN courtside_rating TYPE double precision;

ALTER TABLE app.rating_history
  ALTER COLUMN rating_before TYPE double precision,
  ALTER COLUMN rating_after TYPE double precision;

CREATE TRIGGER player_profiles_partner_rating AFTER UPDATE OF courtside_rating ON app.player_profiles
  FOR EACH ROW EXECUTE FUNCTION app_private.sync_partner_rating();

COMMIT;
