BEGIN;

DROP TRIGGER player_profiles_partner_rating ON app.player_profiles;

ALTER TABLE app.player_profiles
  ALTER COLUMN courtside_rating TYPE double precision,
  ADD CONSTRAINT player_profiles_courtside_rating_range_check
    CHECK (courtside_rating >= -10000 AND courtside_rating <= 10000);

ALTER TABLE app.partner_preferences
  ALTER COLUMN courtside_rating TYPE double precision,
  ADD CONSTRAINT partner_preferences_courtside_rating_range_check
    CHECK (courtside_rating >= -10000 AND courtside_rating <= 10000);

ALTER TABLE app.rating_history
  ALTER COLUMN rating_before TYPE double precision,
  ALTER COLUMN rating_after TYPE double precision,
  ADD CONSTRAINT rating_history_rating_before_range_check
    CHECK (rating_before >= -10000 AND rating_before <= 10000),
  ADD CONSTRAINT rating_history_rating_after_range_check
    CHECK (rating_after >= -10000 AND rating_after <= 10000);

CREATE TRIGGER player_profiles_partner_rating AFTER UPDATE OF courtside_rating ON app.player_profiles
  FOR EACH ROW EXECUTE FUNCTION app_private.sync_partner_rating();

COMMIT;
