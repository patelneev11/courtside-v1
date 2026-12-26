BEGIN;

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

DO $$
DECLARE
  relation text;
  expected integer;
  sensitive_column text;
BEGIN
  FOR relation, expected IN
    SELECT * FROM (VALUES ('clubs',3), ('courts',4), ('court_availability',5),
      ('court_bookings',2), ('coach_lessons',2), ('coach_classes',3), ('class_rosters',2),
      ('class_waitlists',1), ('subscriptions',3), ('payments',2), ('payouts',2),
      ('player_bag_items',2)) AS fixtures(name, rows)
  LOOP
    IF NOT EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'app' AND c.relname = relation AND c.relrowsecurity AND c.relforcerowsecurity
    ) THEN
      RAISE EXCEPTION 'RLS is not enabled and forced on %', relation;
    END IF;
    PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.%I', relation), expected);
    IF has_table_privilege('courtside_auth', 'app.' || relation, 'DELETE, TRUNCATE, TRIGGER')
      OR has_any_column_privilege('courtside_auth', 'app.' || relation,
        'SELECT, INSERT, UPDATE, REFERENCES') THEN
      RAISE EXCEPTION 'Auth adapter has unexpected privileges on %', relation;
    END IF;
    FOR sensitive_column IN
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'app' AND table_name = relation AND starts_with(column_name, 'stripe_')
    LOOP
      IF has_column_privilege('courtside_app', 'app.' || relation, sensitive_column,
        'SELECT, INSERT, UPDATE, REFERENCES') THEN
        RAISE EXCEPTION 'Request role has unexpected access to %.%', relation, sensitive_column;
      END IF;
    END LOOP;
  END LOOP;
END;
$$;
\echo 'PASS: all twelve Phase 2 tables force RLS; pilot fixture counts and sensitive grants'

UPDATE app.users SET is_minor = true WHERE id = '00000000-0000-4000-8000-000000000002';

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '';
SET LOCAL request.jwt.claim.sub = '';

DO $$
DECLARE
  relation text;
  player constant uuid := '00000000-0000-4000-8000-000000000001';
  coach constant uuid := '00000000-0000-4000-8000-000000000003';
  class constant uuid := '25000000-0000-4000-8000-000000000001';
BEGIN
  FOREACH relation IN ARRAY ARRAY['clubs','courts','court_availability','court_bookings',
    'coach_lessons','coach_classes','class_rosters','class_waitlists','subscriptions',
    'payments','payouts','player_bag_items'] LOOP
    PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.%I', relation), 0);
    PERFORM pg_temp.expect_denied(format('INSERT INTO app.%I DEFAULT VALUES', relation));
  END LOOP;
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.player_bag_items (user_id, item_type, brand, model) VALUES (%L, %L, %L, %L)',
    player, 'racket', 'Pilot Racquets', 'Anon'));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.coach_lessons (player_id, coach_id, starts_at, ends_at)
     VALUES (%L, %L, now(), now() + interval ''1 hour'')', player, coach));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.class_rosters (player_id, class_id) VALUES (%L, %L)', player, class));
  PERFORM pg_temp.expect_rows('UPDATE app.court_bookings SET status = ''cancelled'', cancelled_at = now()', 0);
  PERFORM pg_temp.expect_rows('UPDATE app.coach_classes SET title = ''Anonymous''', 0);
  PERFORM pg_temp.expect_rows('DELETE FROM app.player_bag_items', 0);
END;
$$;
\echo 'PASS: unauthenticated Phase 2 requests see no rows and cannot write'

SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';

DO $$
DECLARE
  player constant uuid := '00000000-0000-4000-8000-000000000001';
  other_player constant uuid := '00000000-0000-4000-8000-000000000002';
  coach constant uuid := '00000000-0000-4000-8000-000000000003';
  other_coach constant uuid := '00000000-0000-4000-8000-000000000004';
  public_class constant uuid := '25000000-0000-4000-8000-000000000001';
  draft_class constant uuid := '25000000-0000-4000-8000-000000000002';
  private_class constant uuid := '25000000-0000-4000-8000-000000000003';
  open_slot constant uuid := '22000000-0000-4000-8000-000000000002';
  private_slot constant uuid := '22000000-0000-4000-8000-000000000004';
  book_slot constant text :=
    'INSERT INTO app.court_bookings (player_id, club_id, court_id, availability_id,
       starts_at, ends_at, split_payment_enabled)
     SELECT %L, club_id, court_id, id, starts_at, ends_at, true
     FROM app.court_availability WHERE id = %L';
  request_lesson constant text :=
    'INSERT INTO app.coach_lessons (player_id, coach_id, starts_at, ends_at, notes)
     VALUES (%L, %L, ''2030-06-16 11:00-05'', ''2030-06-16 12:00-05'', ''Serve practice'')';
BEGIN
  PERFORM pg_temp.expect_rows('SELECT address, latitude, longitude FROM app.clubs', 2);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.clubs WHERE city = ''Palatine''', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.courts', 2);
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.court_availability WHERE id = %L', open_slot), 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_availability', 1);
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.coach_classes WHERE id = %L', public_class), 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_classes', 1);
  PERFORM pg_temp.expect_denied('SELECT class_code FROM app.coach_classes');
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_bookings', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_lessons', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_rosters', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_waitlists', 0);
  PERFORM pg_temp.expect_rows('SELECT tier FROM app.subscriptions', 1);
  PERFORM pg_temp.expect_rows('SELECT amount_cents FROM app.payments', 1);
  PERFORM pg_temp.expect_rows('SELECT amount_cents FROM app.payouts', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.player_bag_items', 1);

  PERFORM pg_temp.expect_denied(format(book_slot, other_player, open_slot));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.court_bookings (player_id, club_id, court_id, availability_id, starts_at, ends_at)
     VALUES (%L, ''20000000-0000-4000-8000-000000000003'', ''21000000-0000-4000-8000-000000000003'',
       %L, ''2030-06-15 09:00-05'', ''2030-06-15 10:00-05'')', player, private_slot));
  PERFORM pg_temp.expect_rows(format(book_slot, player, open_slot), 1);
  PERFORM pg_temp.expect_denied('UPDATE app.court_bookings SET status = ''confirmed''');
  PERFORM pg_temp.expect_rows(format(
    'UPDATE app.court_bookings SET status = ''cancelled'', cancelled_at = now(),
       cancellation_reason = ''Schedule change'' WHERE availability_id = %L', open_slot), 1);
  PERFORM pg_temp.expect_rows(format(
    'UPDATE app.court_bookings SET status = ''cancelled'', cancelled_at = now() WHERE player_id = %L',
    other_player), 0);

  PERFORM pg_temp.expect_rows(format(request_lesson, player, coach), 1);
  PERFORM pg_temp.expect_denied(format(request_lesson, other_player, coach));
  PERFORM pg_temp.expect_denied(format(request_lesson, player, other_coach));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.coach_classes (coach_id, title, starts_at, ends_at, max_players)
     VALUES (%L, ''Not a coach'', now(), now() + interval ''1 hour'', 6)', player));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.class_rosters (player_id, class_id) VALUES (%L, %L)', player, private_class));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.class_waitlists (player_id, class_id) VALUES (%L, %L)', player, draft_class));

  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.player_bag_items (user_id, item_type, brand, model)
     VALUES (%L, ''racket'', ''Pilot Racquets'', ''Practice'')', player), 1);
  PERFORM pg_temp.expect_rows('UPDATE app.player_bag_items SET string_tension_lbs = 53 WHERE model = ''Practice''', 1);
  PERFORM pg_temp.expect_rows('DELETE FROM app.player_bag_items WHERE model = ''Practice''', 1);
  PERFORM pg_temp.expect_rows(format('DELETE FROM app.player_bag_items WHERE user_id = %L', other_player), 0);
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.player_bag_items (user_id, item_type, brand, model)
     VALUES (%L, ''racket'', ''Pilot Racquets'', ''Spoofed'')', other_player));

  PERFORM pg_temp.expect_denied('SELECT stripe_subscription_id FROM app.subscriptions');
  PERFORM pg_temp.expect_denied('SELECT stripe_payment_intent_id FROM app.payments');
  PERFORM pg_temp.expect_denied('UPDATE app.court_bookings SET subtotal_cents = 1');
  PERFORM pg_temp.expect_denied('UPDATE app.court_bookings SET platform_fee_cents = 0');
  PERFORM pg_temp.expect_denied('UPDATE app.court_bookings SET total_cents = 0');
  PERFORM pg_temp.expect_denied('UPDATE app.coach_lessons SET rate_cents = 1');
  PERFORM pg_temp.expect_denied('UPDATE app.subscriptions SET tier = ''grand_slam''');
  PERFORM pg_temp.expect_denied('UPDATE app.payments SET amount_cents = 1');
  PERFORM pg_temp.expect_denied('UPDATE app.payouts SET amount_cents = 1');
END;
$$;

SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000002';

DO $$
DECLARE
  player constant uuid := '00000000-0000-4000-8000-000000000002';
  other_player constant uuid := '00000000-0000-4000-8000-000000000001';
  public_class constant uuid := '25000000-0000-4000-8000-000000000001';
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.users WHERE is_minor', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_bookings', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_lessons', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_rosters', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_waitlists', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.subscriptions WHERE tier = ''masters''', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.payments', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.player_bag_items', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_classes', 1);
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.class_waitlists (class_id, player_id) VALUES (%L, %L)', public_class, other_player));
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.class_rosters (class_id, player_id) VALUES (%L, %L)', public_class, player), 1);
  PERFORM pg_temp.expect_denied(format(
    'UPDATE app.class_rosters SET status = ''enrolled'' WHERE class_id = %L', public_class));
  PERFORM pg_temp.expect_rows(format(
    'UPDATE app.class_rosters SET status = ''cancelled'', cancelled_at = now()
     WHERE class_id = %L AND player_id = %L', public_class, player), 1);
  PERFORM pg_temp.expect_rows('UPDATE app.class_waitlists SET status = ''offered''', 0);
END;
$$;

SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';

DO $$
BEGIN
  PERFORM pg_temp.expect_rows('INSERT INTO app.class_waitlists (class_id, player_id)
    VALUES (''25000000-0000-4000-8000-000000000001'', ''00000000-0000-4000-8000-000000000001'')', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_waitlists', 1);
END;
$$;
\echo 'PASS: player and minor isolation, public discovery, booking, lessons, classes and bag'

SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000003';

DO $$
DECLARE
  coach constant uuid := '00000000-0000-4000-8000-000000000003';
  other_coach constant uuid := '00000000-0000-4000-8000-000000000004';
  other_class constant uuid := '25000000-0000-4000-8000-000000000002';
  create_class constant text :=
    'INSERT INTO app.coach_classes (coach_id, title, starts_at, ends_at, max_players)
     VALUES (%L, ''New Draft'', now(), now() + interval ''1 hour'', 6)';
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_classes', 2);
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.coach_classes WHERE id = %L', other_class), 0);
  PERFORM pg_temp.expect_denied(format(create_class, other_coach));
  PERFORM pg_temp.expect_rows(format(create_class, coach), 1);
  PERFORM pg_temp.expect_denied('UPDATE app.coach_classes SET class_code = ''guessed-code''');
  PERFORM pg_temp.expect_rows('UPDATE app.coach_classes SET title = ''New Clinic'' WHERE title = ''New Draft''', 1);
  PERFORM pg_temp.expect_rows(format(
    'UPDATE app.coach_classes SET title = ''Other Coach'' WHERE id = %L', other_class), 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_rosters', 3);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_waitlists', 2);
  PERFORM pg_temp.expect_rows('UPDATE app.class_waitlists SET status = ''offered'', offered_at = now(),
    expires_at = now() + interval ''1 day'' WHERE position = 1', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_lessons', 2);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_bookings', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.player_bag_items', 0);
  PERFORM pg_temp.expect_rows('SELECT amount_cents FROM app.payouts', 1);
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.payouts WHERE coach_id = %L', other_coach), 0);
  PERFORM pg_temp.expect_denied('SELECT stripe_connect_account_id FROM app.payouts');
  PERFORM pg_temp.expect_denied('UPDATE app.payouts SET status = ''paid''');
END;
$$;

SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000004';

DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_rosters', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_waitlists', 0);
  PERFORM pg_temp.expect_rows('UPDATE app.class_waitlists SET status = ''cancelled''', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_lessons', 1);
END;
$$;
\echo 'PASS: coach isolation for drafts, rosters, waitlists, lessons and payouts'

SET LOCAL ROLE courtside_auth;

DO $$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['clubs','courts','court_availability','court_bookings',
    'coach_lessons','coach_classes','class_rosters','class_waitlists','subscriptions',
    'payments','payouts','player_bag_items'] LOOP
    PERFORM pg_temp.expect_denied(format('SELECT 1 FROM app.%I', relation));
    PERFORM pg_temp.expect_denied(format('INSERT INTO app.%I DEFAULT VALUES', relation));
  END LOOP;
END;
$$;
\echo 'PASS: Auth.js role has no access to any Phase 2 table'

ROLLBACK;
