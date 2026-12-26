BEGIN;

DROP TRIGGER player_profiles_partner_rating ON app.player_profiles;

ALTER TABLE app.player_profiles
  DROP CONSTRAINT player_profiles_courtside_rating_range_check,
  ALTER COLUMN courtside_rating DROP DEFAULT,
  ALTER COLUMN courtside_rating TYPE numeric(7,2) USING round(courtside_rating::numeric, 2)::numeric(7,2),
  ALTER COLUMN courtside_rating SET DEFAULT 1500.00;

ALTER TABLE app.partner_preferences
  DROP CONSTRAINT partner_preferences_courtside_rating_range_check,
  ALTER COLUMN courtside_rating DROP DEFAULT,
  ALTER COLUMN courtside_rating TYPE numeric(7,2) USING round(courtside_rating::numeric, 2)::numeric(7,2),
  ALTER COLUMN courtside_rating SET DEFAULT 1500;

ALTER TABLE app.rating_history
  DROP CONSTRAINT rating_history_rating_before_range_check,
  DROP CONSTRAINT rating_history_rating_after_range_check,
  ALTER COLUMN rating_before TYPE numeric(7,2) USING round(rating_before::numeric, 2)::numeric(7,2),
  ALTER COLUMN rating_after TYPE numeric(7,2) USING round(rating_after::numeric, 2)::numeric(7,2);

CREATE TRIGGER player_profiles_partner_rating AFTER UPDATE OF courtside_rating ON app.player_profiles
  FOR EACH ROW EXECUTE FUNCTION app_private.sync_partner_rating();

COMMIT;
