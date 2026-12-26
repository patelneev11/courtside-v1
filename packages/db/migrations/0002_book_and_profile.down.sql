BEGIN;

DROP TABLE app.booking_confirmation_outbox;
DROP TABLE app.payment_events;
DROP TABLE app.idempotency_keys;
DROP TABLE app.player_bag_items;
DROP TABLE app.coach_reviews;
DROP TABLE app.payouts;
DROP TABLE app.refunds;
DROP TABLE app.payments;
DROP TABLE app.subscriptions;
DROP TABLE app.class_waitlists;
DROP TABLE app.class_rosters;
DROP TABLE app.coach_classes;
DROP FUNCTION app.has_class_membership(uuid);
DROP TABLE app.coach_lessons;
DROP TABLE app.court_bookings;
DROP TABLE app.court_holds;
DROP TABLE app.court_availability;
DROP FUNCTION app.is_public_slot_open(uuid);
DROP TABLE app.coach_openings;
DROP TABLE app.courts;
DROP TABLE app.clubs;
DROP TABLE app.reservation_guards;

DROP FUNCTION app.keep_financial_provider_ids();
DROP FUNCTION app.set_booking_payment_payer();
DROP FUNCTION app.enforce_review_verification();
DROP FUNCTION app.current_user_is_screened_adult();
DROP FUNCTION app.stamp_booking_cancellation();
DROP FUNCTION app.enforce_class_participation();
DROP FUNCTION app.guard_court_class_publication();
DROP FUNCTION app.enforce_booking_age();
DROP FUNCTION app.is_screened_adult(uuid);
DROP FUNCTION app.enqueue_booking_confirmation();
DROP FUNCTION app.enforce_refund_total();
DROP FUNCTION app.enforce_split_payment_total();
DROP FUNCTION app.enforce_booking_reservation();
DROP FUNCTION app.lock_booking_resource(text, uuid);

DROP POLICY users_service_age_update ON app.users;
DROP POLICY player_profiles_service_insert ON app.player_profiles;
REVOKE INSERT (user_id, display_name, self_reported_utr, self_reported_ntrp, courtside_rating,
  rating_confidence, dominant_hand, backhand_style, preferred_surface, home_city, home_state,
  home_zip, home_radius_miles) ON app.player_profiles FROM courtside_service;
DROP POLICY users_service_age_read ON app.users;
DROP POLICY users_read_for_booking_checks ON app.users;
REVOKE SELECT (id, is_minor, age_screened_at), UPDATE (is_minor, age_screened_at)
  ON app.users FROM courtside_service;
ALTER TABLE app.users DROP COLUMN age_screened_at;

DO $$
BEGIN
  IF EXISTS (
    SELECT FROM pg_extension
    WHERE extname = 'btree_gist' AND extnamespace = 'courtside_booking_extensions'::regnamespace
  ) THEN
    DROP EXTENSION btree_gist;
  END IF;
  DROP SCHEMA courtside_booking_extensions;
EXCEPTION WHEN dependent_objects_still_exist THEN
  NULL;
END;
$$;

COMMIT;
