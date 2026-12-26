BEGIN;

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
DROP TABLE app.courts;
DROP TABLE app.clubs;

COMMIT;
