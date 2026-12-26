BEGIN;

DROP TRIGGER player_profiles_partner_rating ON app.player_profiles;

ALTER TABLE app.player_profiles
  ALTER COLUMN courtside_rating DROP DEFAULT,
  ALTER COLUMN courtside_rating TYPE numeric(7,2) USING round(courtside_rating::numeric, 2)::numeric(7,2),
  ALTER COLUMN courtside_rating SET DEFAULT 1500.00;

ALTER TABLE app.partner_preferences
  ALTER COLUMN courtside_rating DROP DEFAULT,
  ALTER COLUMN courtside_rating TYPE numeric(7,2) USING round(courtside_rating::numeric, 2)::numeric(7,2),
  ALTER COLUMN courtside_rating SET DEFAULT 1500;

ALTER TABLE app.rating_history
  ALTER COLUMN rating_before TYPE numeric(7,2) USING round(rating_before::numeric, 2)::numeric(7,2),
  ALTER COLUMN rating_after TYPE numeric(7,2) USING round(rating_after::numeric, 2)::numeric(7,2);

CREATE TRIGGER player_profiles_partner_rating AFTER UPDATE OF courtside_rating ON app.player_profiles
  FOR EACH ROW EXECUTE FUNCTION app_private.sync_partner_rating();

COMMIT;
