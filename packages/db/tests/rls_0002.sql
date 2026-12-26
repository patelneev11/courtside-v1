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

CREATE FUNCTION pg_temp.expect_error(statement text, expected text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE statement;
  RAISE EXCEPTION 'Expected SQLSTATE %: %', expected, statement;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE <> expected THEN
    RAISE;
  END IF;
END;
$$;

DO $$
DECLARE
  relation text;
  expected integer;
  sensitive_column text;
BEGIN
  FOR relation, expected IN
    SELECT * FROM (VALUES ('clubs',3), ('courts',4), ('coach_openings',1), ('court_availability',6), ('court_holds',2),
      ('court_bookings',2), ('coach_lessons',2), ('coach_classes',3), ('class_rosters',2),
      ('class_waitlists',1), ('subscriptions',3), ('payments',2), ('refunds',2), ('payouts',2),
      ('coach_reviews',2), ('player_bag_items',2)) AS fixtures(name, rows)
  LOOP
    IF NOT EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'app' AND c.relname = relation AND c.relrowsecurity AND c.relforcerowsecurity
    ) THEN
      RAISE EXCEPTION 'RLS is not enabled and forced on %', relation;
    END IF;
    IF has_table_privilege('courtside_service', 'app.' || relation, 'DELETE, TRUNCATE, TRIGGER')
      OR (relation <> 'player_bag_items' AND NOT (
        has_table_privilege('courtside_service', 'app.' || relation, 'SELECT')
        AND has_table_privilege('courtside_service', 'app.' || relation, 'INSERT')
        AND has_any_column_privilege('courtside_service', 'app.' || relation, 'UPDATE')
      )) THEN
      RAISE EXCEPTION 'Unexpected service privileges on %', relation;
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

DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ''app'' AND c.relrowsecurity AND c.relforcerowsecurity AND c.relname IN
    (''reservation_guards'', ''idempotency_keys'', ''payment_events'', ''booking_confirmation_outbox'')', 4);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.idempotency_keys', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.payment_events', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.booking_confirmation_outbox WHERE court_booking_id IS NOT NULL', 4);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.booking_confirmation_outbox WHERE roster_id IS NOT NULL', 4);
END;
$$;
\echo 'PASS: all twenty Phase 2 tables force RLS; pilot fixture counts and sensitive grants'

UPDATE app.users SET is_minor = true WHERE id = '00000000-0000-4000-8000-000000000002';

INSERT INTO app.coach_openings (coach_id, starts_at, ends_at, rate_cents)
VALUES ('00000000-0000-4000-8000-000000000004', '2030-06-17 10:00-05', '2030-06-17 11:00-05', 6500);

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
  FOREACH relation IN ARRAY ARRAY['clubs','courts','coach_openings','court_availability','court_holds','court_bookings',
    'coach_lessons','coach_classes','class_rosters','class_waitlists','subscriptions',
    'payments','refunds','payouts','coach_reviews','player_bag_items'] LOOP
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
  PERFORM pg_temp.expect_rows('UPDATE app.court_bookings SET status = ''cancelled''', 0);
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
  held_slot constant uuid := '22000000-0000-4000-8000-000000000006';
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
  PERFORM pg_temp.expect_rows('SELECT external_booking_url FROM app.clubs WHERE external_booking_url IS NOT NULL', 1);
  PERFORM pg_temp.expect_denied('SELECT adapter_config FROM app.clubs');
  PERFORM pg_temp.expect_denied('UPDATE app.clubs SET external_booking_url = NULL');
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_bookings WHERE provider_sync_status = ''not_required''', 1);
  PERFORM pg_temp.expect_denied('SELECT provider_booking_ref, provider_synced_at FROM app.court_bookings');
  PERFORM pg_temp.expect_denied('UPDATE app.court_bookings SET provider_sync_status = ''synced''');
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_openings', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.clubs WHERE city = ''Palatine''', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.courts', 2);
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.court_availability WHERE id = %L', open_slot), 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_availability', 1);
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.court_availability WHERE id = %L', held_slot), 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_holds WHERE status = ''converted''', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_holds WHERE status = ''active''', 0);
  PERFORM pg_temp.expect_denied('SELECT external_hold_id FROM app.court_holds');
  PERFORM pg_temp.expect_denied('UPDATE app.court_holds SET status = ''released''');
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.coach_classes WHERE id = %L', public_class), 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_classes', 1);
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.coach_classes WHERE id = %L', private_class), 0);
  PERFORM pg_temp.expect_denied('SELECT class_code FROM app.coach_classes');
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_bookings', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_lessons', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_rosters', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_waitlists', 0);
  PERFORM pg_temp.expect_rows('SELECT tier FROM app.subscriptions', 1);
  PERFORM pg_temp.expect_rows('SELECT amount_cents FROM app.payments', 1);
  PERFORM pg_temp.expect_rows('SELECT amount_cents FROM app.refunds WHERE status = ''succeeded''', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.refunds WHERE status = ''pending''', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_reviews WHERE is_verified AND is_public', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_reviews WHERE NOT is_public', 0);
  PERFORM pg_temp.expect_rows('SELECT amount_cents FROM app.payouts', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.player_bag_items', 1);

  PERFORM pg_temp.expect_denied(format(book_slot, other_player, open_slot));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.court_bookings (player_id, club_id, court_id, availability_id, starts_at, ends_at)
     VALUES (%L, ''20000000-0000-4000-8000-000000000003'', ''21000000-0000-4000-8000-000000000003'',
       %L, ''2030-06-15 09:00-05'', ''2030-06-15 10:00-05'')', player, private_slot));
  PERFORM pg_temp.expect_denied(format(book_slot, player, open_slot));
  PERFORM pg_temp.expect_denied('UPDATE app.court_bookings SET status = ''confirmed''');
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.court_availability WHERE id = %L', open_slot), 1);
  PERFORM pg_temp.expect_rows(format(
    'UPDATE app.court_bookings SET status = ''cancelled'' WHERE player_id = %L',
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
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.coach_reviews (player_id, coach_id, class_id, rating) VALUES (%L, %L, %L, 5)',
    player, coach, public_class));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.coach_reviews (player_id, coach_id, lesson_id, rating)
     SELECT %L, coach_id, id, 5 FROM app.coach_lessons WHERE status = ''requested''', player));
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.coach_reviews (player_id, coach_id, lesson_id, rating)
     VALUES (%L, %L, ''24000000-0000-4000-8000-000000000002'', 5)', player, other_coach));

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
  PERFORM pg_temp.expect_denied('SELECT stripe_refund_id FROM app.refunds');
  PERFORM pg_temp.expect_denied('SELECT player_id, lesson_id, class_id FROM app.coach_reviews');
  PERFORM pg_temp.expect_denied('UPDATE app.court_bookings SET subtotal_cents = 1');
  PERFORM pg_temp.expect_denied('UPDATE app.court_bookings SET platform_fee_cents = 0');
  PERFORM pg_temp.expect_denied('UPDATE app.court_bookings SET total_cents = 0');
  PERFORM pg_temp.expect_denied('UPDATE app.coach_lessons SET rate_cents = 1');
  PERFORM pg_temp.expect_denied('UPDATE app.subscriptions SET tier = ''grand_slam''');
  PERFORM pg_temp.expect_denied('UPDATE app.payments SET amount_cents = 1');
  PERFORM pg_temp.expect_denied('UPDATE app.refunds SET status = ''succeeded''');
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
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_holds WHERE status = ''active''', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_holds WHERE status = ''converted''', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_lessons', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_rosters', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_waitlists', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.subscriptions WHERE tier = ''masters''', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.payments', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.refunds WHERE status = ''pending''', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_reviews', 2);
  PERFORM pg_temp.expect_rows('UPDATE app.coach_reviews SET rating = 5 WHERE NOT is_public', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.coach_reviews SET rating = 1 WHERE is_public', 0);
  PERFORM pg_temp.expect_denied('UPDATE app.coach_reviews SET is_public = true');
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.player_bag_items', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_classes', 2);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_classes
    WHERE id = ''25000000-0000-4000-8000-000000000003'' AND NOT is_public', 1);
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.class_waitlists (class_id, player_id) VALUES (%L, %L)', public_class, other_player));
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.class_rosters (class_id, player_id) VALUES (%L, %L)', public_class, player), 1);
  PERFORM pg_temp.expect_denied(format(
    'UPDATE app.class_rosters SET status = ''enrolled'' WHERE class_id = %L', public_class));
  PERFORM pg_temp.expect_rows(format(
    'UPDATE app.class_rosters SET status = ''cancelled''
     WHERE class_id = %L AND player_id = %L', public_class, player), 1);
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.class_rosters (class_id, player_id) VALUES (%L, %L)', public_class, player), 1);
  PERFORM pg_temp.expect_rows(format(
    'SELECT 1 FROM app.class_rosters WHERE class_id = %L AND status = ''cancelled''', public_class), 1);
  PERFORM pg_temp.expect_rows(format(
    'SELECT 1 FROM app.class_rosters WHERE class_id = %L AND status = ''pending''', public_class), 1);
  BEGIN
    INSERT INTO app.class_rosters (class_id, player_id) VALUES (public_class, player);
    RAISE EXCEPTION 'A class may only have one live roster row per player';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
  PERFORM pg_temp.expect_rows('UPDATE app.class_waitlists SET status = ''offered''', 0);
  PERFORM pg_temp.expect_rows('UPDATE app.coach_lessons SET status = ''cancelled''
    WHERE player_id = ''00000000-0000-4000-8000-000000000001''', 0);
  PERFORM pg_temp.expect_denied('INSERT INTO app.coach_lessons (player_id, coach_id, starts_at, ends_at)
    VALUES (''00000000-0000-4000-8000-000000000002'', ''00000000-0000-4000-8000-000000000003'',
    now() + interval ''1 day'', now() + interval ''1 day 1 hour'')');
  PERFORM pg_temp.expect_denied('SELECT age_screened_at FROM app.users');
END;
$$;
\echo 'PASS: a player can re-request enrollment after cancelling, with only one live request'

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
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_rosters', 4);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_waitlists', 2);
  PERFORM pg_temp.expect_rows('UPDATE app.class_waitlists SET status = ''offered'', offered_at = now(),
    expires_at = now() + interval ''1 day'' WHERE position = 1', 1);
  PERFORM pg_temp.expect_denied('UPDATE app.class_waitlists SET status = ''promoted'' WHERE position = 1');
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_lessons', 2);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_bookings', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_holds', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.refunds', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_reviews WHERE NOT is_public', 0);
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
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_reviews WHERE NOT is_public', 0);
  PERFORM pg_temp.expect_rows('UPDATE app.coach_reviews SET rating = 1', 0);
END;
$$;
\echo 'PASS: coach isolation for drafts, rosters, waitlists, lessons and payouts'

SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000003';
DO $$
DECLARE
  coach constant uuid := '00000000-0000-4000-8000-000000000003';
  other_coach constant uuid := '00000000-0000-4000-8000-000000000004';
  create_opening constant text :=
    'INSERT INTO app.coach_openings (coach_id, starts_at, ends_at, rate_cents)
     VALUES (%L, %L, %L, 8500)';
  create_court_class constant text :=
    'INSERT INTO app.coach_classes
     (coach_id, club_id, court_id, title, starts_at, ends_at, max_players, status)
     VALUES (''00000000-0000-4000-8000-000000000003'', ''20000000-0000-4000-8000-000000000001'',
       ''21000000-0000-4000-8000-000000000001'', ''Court class'', ''2031-01-01 12:00+00'',
       ''2031-01-01 13:00+00'', 6, %L)';
BEGIN
  PERFORM pg_temp.expect_denied(format(create_opening, other_coach, '2030-06-17 11:00-05', '2030-06-17 12:00-05'));
  PERFORM pg_temp.expect_error(format(create_opening, coach, '2030-06-17 10:30-05', '2030-06-17 11:30-05'), '23P01');
  PERFORM pg_temp.expect_rows(format(create_opening, coach, '2030-06-17 11:00-05', '2030-06-17 12:00-05'), 1);
  PERFORM pg_temp.expect_denied('UPDATE app.coach_openings SET status = ''booked'' WHERE court_id IS NULL');
  PERFORM pg_temp.expect_rows('UPDATE app.coach_openings SET status = ''cancelled'' WHERE court_id IS NULL', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.coach_openings SET status = ''cancelled'' WHERE court_id IS NOT NULL', 0);
  PERFORM pg_temp.expect_denied('UPDATE app.coach_openings SET court_id = NULL');
  PERFORM pg_temp.expect_denied(format(create_court_class, 'published'));
  PERFORM pg_temp.expect_rows(format(create_court_class, 'draft'), 1);
  PERFORM pg_temp.expect_denied('UPDATE app.coach_classes SET status = ''published'' WHERE title = ''Court class''');
  PERFORM pg_temp.expect_error('UPDATE app.coach_classes SET ends_at = starts_at + interval ''8 hours 1 second''
    WHERE title = ''Court class''', '23514');
  PERFORM pg_temp.expect_error('UPDATE app.coach_classes SET recurrence_rule = ''FREQ=WEEKLY''
    WHERE title = ''Court class''', '23514');
END;
$$;
SET LOCAL ROLE courtside_service;
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('UPDATE app.coach_classes SET status = ''published'',
    ends_at = starts_at + interval ''8 hours'' WHERE title = ''Court class''', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.coach_openings SET status = ''booked'' WHERE court_id IS NOT NULL', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.clubs WHERE adapter_config ->> ''location'' = ''arlington''', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.court_bookings SET provider_booking_ref = ''fixture-booking'',
    provider_sync_status = ''synced'', provider_synced_at = now() WHERE hold_id IS NOT NULL', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_bookings WHERE provider_booking_ref = ''fixture-booking''
    AND provider_sync_status = ''synced'' AND provider_synced_at IS NOT NULL', 1);
END;
$$;
\echo 'PASS: coaches can draft court classes but cannot publish them; class duration and recurrence are constrained'
\echo 'PASS: coach openings and provider data enforce request-role and service boundaries'

SET LOCAL ROLE courtside_app;
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('UPDATE app.coach_classes SET title = ''Updated court class'', max_players = 7
    WHERE title = ''Court class'' AND status = ''published'' AND court_id IS NOT NULL', 1);
  PERFORM pg_temp.expect_denied('UPDATE app.coach_classes SET ends_at = ends_at - interval ''1 hour''
    WHERE title = ''Updated court class''');
END;
$$;
SAVEPOINT courtless_class;
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('UPDATE app.coach_classes SET status = ''published'',
    starts_at = ''2031-01-02 12:00+00'', ends_at = ''2031-01-02 13:00+00'' WHERE title = ''New Clinic''', 1);
  PERFORM pg_temp.expect_denied('UPDATE app.coach_classes SET club_id = ''20000000-0000-4000-8000-000000000001'',
    court_id = ''21000000-0000-4000-8000-000000000001'' WHERE title = ''New Clinic''');
END;
$$;
ROLLBACK TO courtless_class;
RELEASE SAVEPOINT courtless_class;
\echo 'PASS: coaches can edit published court class details but cannot attach a court or reschedule its reservation'

DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.clubs
    WHERE id = ''20000000-0000-4000-8000-000000000003''', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.courts
    WHERE id = ''21000000-0000-4000-8000-000000000003''', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_classes
    WHERE id = ''25000000-0000-4000-8000-000000000003'' AND status = ''published''', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.coach_classes SET title = ''Private clinic update'', max_players = 7
    WHERE id = ''25000000-0000-4000-8000-000000000003''', 1);
  PERFORM pg_temp.expect_denied('UPDATE app.coach_classes SET club_id = ''20000000-0000-4000-8000-000000000003''
    WHERE title = ''New Clinic''');
END;
$$;
\echo 'PASS: coaches can edit published classes at active private venues without gaining venue access'

SET LOCAL ROLE courtside_auth;

DO $$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['clubs','courts','coach_openings','court_availability','court_holds','court_bookings',
    'coach_lessons','coach_classes','class_rosters','class_waitlists','subscriptions',
    'payments','refunds','payouts','coach_reviews','player_bag_items','reservation_guards',
    'idempotency_keys','payment_events','booking_confirmation_outbox'] LOOP
    PERFORM pg_temp.expect_denied(format('SELECT 1 FROM app.%I', relation));
    PERFORM pg_temp.expect_denied(format('INSERT INTO app.%I DEFAULT VALUES', relation));
  END LOOP;
END;
$$;
\echo 'PASS: Auth.js role has no access to any Phase 2 table'

SET LOCAL ROLE courtside_service;
SET LOCAL app.current_user_id = '';

DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.clubs', 3);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.courts', 4);
  PERFORM pg_temp.expect_rows('SELECT external_slot_id FROM app.court_availability', 6);
  PERFORM pg_temp.expect_rows('SELECT external_hold_id FROM app.court_holds', 2);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_bookings WHERE hold_id IS NOT NULL', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_lessons', 3);
  PERFORM pg_temp.expect_rows('SELECT class_code FROM app.coach_classes', 5);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_rosters', 4);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_waitlists', 2);
  PERFORM pg_temp.expect_rows('SELECT stripe_subscription_id FROM app.subscriptions', 3);
  PERFORM pg_temp.expect_rows('SELECT stripe_payment_intent_id FROM app.payments', 2);
  PERFORM pg_temp.expect_rows('SELECT stripe_refund_id FROM app.refunds', 2);
  PERFORM pg_temp.expect_rows('SELECT stripe_payout_id FROM app.payouts', 2);
  PERFORM pg_temp.expect_rows('SELECT player_id FROM app.coach_reviews', 2);
  PERFORM pg_temp.expect_denied('SELECT notes FROM app.player_bag_items');
  PERFORM pg_temp.expect_rows('SELECT is_minor, age_screened_at FROM app.users WHERE age_screened_at IS NOT NULL', 4);
  PERFORM pg_temp.expect_denied('SELECT password_hash FROM app.users');
  PERFORM pg_temp.expect_denied('DELETE FROM app.payments');

  PERFORM pg_temp.expect_rows('UPDATE app.court_holds SET status = ''released'' WHERE status = ''active''', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.court_availability SET status = ''open'' WHERE status = ''held''', 1);
  PERFORM pg_temp.expect_rows('INSERT INTO app.court_holds
    (availability_id, club_id, court_id, player_id, starts_at, ends_at, expires_at)
    SELECT id, club_id, court_id, ''00000000-0000-4000-8000-000000000002'', starts_at, ends_at,
      starts_at - interval ''1 hour'' FROM app.court_availability
    WHERE id = ''22000000-0000-4000-8000-000000000006''', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.court_availability SET status = ''held''
    WHERE id = ''22000000-0000-4000-8000-000000000006''', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.court_availability SET status = ''open''
    WHERE id = ''22000000-0000-4000-8000-000000000006''', 1);
  PERFORM pg_temp.expect_rows('INSERT INTO app.court_bookings
    (availability_id, club_id, court_id, player_id, starts_at, ends_at, expires_at)
    SELECT id, club_id, court_id, ''00000000-0000-4000-8000-000000000002'', starts_at, ends_at,
      starts_at - interval ''1 hour''
    FROM app.court_availability WHERE id = ''22000000-0000-4000-8000-000000000002''', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.court_bookings SET platform_fee_cents = 200
    WHERE hold_id IS NOT NULL', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.refunds SET stripe_refund_id = ''re_test_morgan'', status = ''succeeded''
    WHERE status = ''pending''', 1);
  PERFORM pg_temp.expect_rows('INSERT INTO app.refunds (payment_id, payer_id, currency, amount_cents)
    SELECT id, payer_id, currency, 100 FROM app.payments WHERE stripe_payment_intent_id = ''pi_test_taylor''', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.coach_classes SET max_players = 1 WHERE class_code = ''pilot-rally''', 1);
  PERFORM pg_temp.expect_error('UPDATE app.class_rosters SET status = ''enrolled'', enrolled_at = now()
    WHERE class_id = ''25000000-0000-4000-8000-000000000001'' AND status = ''pending''', '23514');
  PERFORM pg_temp.expect_error('UPDATE app.class_rosters SET status = ''attended''
    WHERE class_id = ''25000000-0000-4000-8000-000000000001'' AND status = ''enrolled''', '23514');
  PERFORM pg_temp.expect_rows('UPDATE app.coach_classes SET starts_at = ''2024-06-15 13:00-05'',
    ends_at = ''2024-06-15 14:00-05'' WHERE class_code = ''pilot-rally''', 1);
  PERFORM pg_temp.expect_rows('UPDATE app.coach_lessons SET status = ''completed'',
    starts_at = ''2024-06-16 11:00-05'', ends_at = ''2024-06-16 12:00-05'' WHERE status = ''requested''', 1);
  PERFORM pg_temp.expect_rows('INSERT INTO app.class_waitlists (class_id, player_id)
    VALUES (''25000000-0000-4000-8000-000000000003'', ''00000000-0000-4000-8000-000000000001'')', 1);
  BEGIN
    INSERT INTO app.refunds (payment_id, payer_id, amount_cents)
    VALUES ('27000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 100);
    RAISE EXCEPTION 'A refund must have the same payer as its payment';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;
END;
$$;
\echo 'PASS: service role manages provider holds, booking fees and refunds without private profile or auth access'

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';

DO $$
DECLARE
  player constant uuid := '00000000-0000-4000-8000-000000000001';
  coach constant uuid := '00000000-0000-4000-8000-000000000003';
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_availability', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_classes
    WHERE id = ''25000000-0000-4000-8000-000000000003'' AND NOT is_public', 1);
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.coach_reviews (player_id, coach_id, lesson_id, rating, comment)
     SELECT %L, coach_id, id, 5, ''Serve review'' FROM app.coach_lessons WHERE notes = ''Serve practice''',
    player), 1);
  PERFORM pg_temp.expect_denied(format(
    'INSERT INTO app.coach_reviews (player_id, coach_id, class_id, rating)
     VALUES (%L, %L, ''25000000-0000-4000-8000-000000000001'', 4)', player, coach));
  PERFORM pg_temp.expect_rows('UPDATE app.coach_reviews SET rating = 4 WHERE comment = ''Serve review''', 1);
END;
$$;

SET LOCAL ROLE courtside_service;
UPDATE app.class_rosters SET status = 'attended'
WHERE class_id = '25000000-0000-4000-8000-000000000001' AND status = 'enrolled';

SET LOCAL ROLE courtside_app;
DO $$
DECLARE
  player constant uuid := '00000000-0000-4000-8000-000000000001';
  coach constant uuid := '00000000-0000-4000-8000-000000000003';
BEGIN
  PERFORM pg_temp.expect_rows(format(
    'INSERT INTO app.coach_reviews (player_id, coach_id, class_id, rating)
     VALUES (%L, %L, ''25000000-0000-4000-8000-000000000001'', 4)', player, coach), 1);
  PERFORM pg_temp.expect_rows('UPDATE app.coach_reviews SET rating = 4 WHERE comment = ''Serve review''', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_reviews WHERE is_verified AND NOT is_public', 2);
  BEGIN
    INSERT INTO app.coach_reviews (player_id, coach_id, class_id, rating)
    VALUES (player, coach, '25000000-0000-4000-8000-000000000001', 5);
    RAISE EXCEPTION 'A class may only be reviewed once per enrolled player';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
END;
$$;
\echo 'PASS: verified reviews require a completed lesson or attended class and hide authorship'
\echo 'PASS: roster and waitlist members can see their invite-only classes'
\echo 'PASS: pending bookings and active holds hide otherwise open slots from other players'

SET LOCAL ROLE courtside_service;
UPDATE app.clubs SET is_active = false WHERE id = '20000000-0000-4000-8000-000000000001';
UPDATE app.courts SET is_active = false WHERE id = '21000000-0000-4000-8000-000000000001';

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000002';
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_classes
    WHERE id = ''25000000-0000-4000-8000-000000000001''', 1);
  PERFORM pg_temp.expect_denied('INSERT INTO app.class_rosters (class_id, player_id)
    VALUES (''25000000-0000-4000-8000-000000000001'', ''00000000-0000-4000-8000-000000000002'')');
  PERFORM pg_temp.expect_denied('INSERT INTO app.class_waitlists (class_id, player_id)
    VALUES (''25000000-0000-4000-8000-000000000001'', ''00000000-0000-4000-8000-000000000002'')');
END;
$$;

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000003';

DO $$
BEGIN
  PERFORM pg_temp.expect_denied('UPDATE app.coach_classes SET title = ''Closed Venue''
    WHERE id = ''25000000-0000-4000-8000-000000000001''');
END;
$$;

SET LOCAL ROLE courtside_service;
UPDATE app.users SET is_minor = true WHERE id = '00000000-0000-4000-8000-000000000003';
DO $$
BEGIN
  PERFORM pg_temp.expect_denied('INSERT INTO app.class_rosters (class_id, player_id, status, enrolled_at)
    VALUES (''25000000-0000-4000-8000-000000000003'', ''00000000-0000-4000-8000-000000000001'', ''enrolled'', now())');
  PERFORM pg_temp.expect_denied('INSERT INTO app.class_waitlists (class_id, player_id)
    VALUES (''25000000-0000-4000-8000-000000000003'', ''00000000-0000-4000-8000-000000000002'')');
  PERFORM pg_temp.expect_denied('INSERT INTO app.coach_lessons (coach_id, player_id, starts_at, ends_at)
    VALUES (''00000000-0000-4000-8000-000000000003'', ''00000000-0000-4000-8000-000000000001'',
      now() + interval ''1 day'', now() + interval ''1 day 1 hour'')');
  PERFORM pg_temp.expect_error('INSERT INTO app.coach_lessons (coach_id, player_id, starts_at, ends_at)
    VALUES (''00000000-0000-4000-8000-000000000004'', ''00000000-0000-4000-8000-000000000004'',
      now() + interval ''1 day'', now() + interval ''1 day 1 hour'')', '23514');
END;
$$;
SET LOCAL ROLE courtside_app;
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('UPDATE app.coach_classes SET status = ''cancelled''
    WHERE id = ''25000000-0000-4000-8000-000000000001''', 1);
END;
$$;
\echo 'PASS: visible classes reject new requests at inactive venues; ineligible coaches can cancel'

RESET ROLE;
UPDATE app.users SET is_minor = false WHERE id = '00000000-0000-4000-8000-000000000003';

SET LOCAL ROLE courtside_service;
INSERT INTO app.coach_lessons (coach_id, player_id, starts_at, ends_at, notes)
VALUES ('00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000001',
  now() + interval '1 day', now() + interval '1 day 1 hour', 'Participant cancellation');
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000004';
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('UPDATE app.coach_lessons SET status = ''cancelled''
    WHERE notes = ''Participant cancellation''', 0);
END;
$$;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('UPDATE app.coach_lessons SET status = ''cancelled''
    WHERE notes = ''Participant cancellation''', 1);
END;
$$;
\echo 'PASS: lesson cancellation requires participation; lesson age and self-lesson checks apply to service writes'

RESET ROLE;
INSERT INTO app.payments (id, payer_id, lesson_id, amount_cents, status) VALUES
  ('27000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000001',
    '24000000-0000-4000-8000-000000000001', 9180, 'succeeded');
INSERT INTO app.payments (id, payer_id, class_id, amount_cents, status) VALUES
  ('27000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000001',
    '25000000-0000-4000-8000-000000000001', 3000, 'succeeded');
INSERT INTO app.refunds (payment_id, payer_id, amount_cents, status)
  SELECT id, payer_id, 100, 'succeeded' FROM app.payments WHERE lesson_id IS NOT NULL OR class_id IS NOT NULL;

SET LOCAL ROLE courtside_auth;
DO $$
BEGIN
  PERFORM pg_temp.expect_error('DELETE FROM app.users WHERE id = ''00000000-0000-4000-8000-000000000003''', '23503');
  PERFORM pg_temp.expect_error('DELETE FROM app.users WHERE id = ''00000000-0000-4000-8000-000000000001''', '23503');
END;
$$;

RESET ROLE;
DO $$
BEGIN
  PERFORM pg_temp.expect_error('DELETE FROM app.court_bookings WHERE id = ''23000000-0000-4000-8000-000000000001''', '23503');
  PERFORM pg_temp.expect_error('DELETE FROM app.coach_lessons WHERE id = ''24000000-0000-4000-8000-000000000001''', '23503');
  PERFORM pg_temp.expect_error('DELETE FROM app.coach_classes WHERE id = ''25000000-0000-4000-8000-000000000001''', '23503');
  PERFORM pg_temp.expect_error('DELETE FROM app.payments WHERE id = ''27000000-0000-4000-8000-000000000001''', '23503');
END;
$$;

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';

DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.payments WHERE amount_cents IN (2592, 9180, 3000)', 3);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.refunds r JOIN app.payments p ON p.id = r.payment_id
    WHERE p.amount_cents IN (2592, 9180, 3000)', 4);
END;
$$;
\echo 'PASS: deleting participants or paid reservations cannot remove or detach financial records'

DO $$
DECLARE
  relation text;
  write_column text;
BEGIN
  FOR relation, write_column IN
    SELECT * FROM (VALUES ('subscriptions','status'), ('payments','status'), ('refunds','status'),
      ('payouts','status'), ('payment_events','event_type'), ('idempotency_keys','operation'),
      ('booking_confirmation_outbox','status')) AS tables(name, col)
  LOOP
    PERFORM pg_temp.expect_denied(format('INSERT INTO app.%I DEFAULT VALUES', relation));
    PERFORM pg_temp.expect_denied(format('UPDATE app.%I SET %I = DEFAULT', relation, write_column));
    PERFORM pg_temp.expect_denied(format('DELETE FROM app.%I', relation));
  END LOOP;
  PERFORM pg_temp.expect_denied('SELECT * FROM app.payment_events');
  PERFORM pg_temp.expect_denied('SELECT * FROM app.idempotency_keys');
  PERFORM pg_temp.expect_denied('SELECT * FROM app.booking_confirmation_outbox');
  PERFORM pg_temp.expect_denied('UPDATE app.users SET age_screened_at = now()');
  PERFORM pg_temp.expect_denied('UPDATE app.court_bookings SET cancelled_at = ''2000-01-01''');
  PERFORM pg_temp.expect_denied('UPDATE app.coach_lessons SET cancelled_at = ''2000-01-01''');
  PERFORM pg_temp.expect_denied('UPDATE app.class_rosters SET cancelled_at = ''2000-01-01''');
END;
$$;
\echo 'PASS: clients cannot write financial or outbox rows, backdate cancellations, or set age screening'

SET LOCAL ROLE courtside_service;
DO $$
DECLARE
  player constant uuid := '00000000-0000-4000-8000-000000000001';
  other_player constant uuid := '00000000-0000-4000-8000-000000000002';
  coach constant uuid := '00000000-0000-4000-8000-000000000003';
  payment constant uuid := '27000000-0000-4000-8000-000000000001';
  failed_payment constant uuid := '27000000-0000-4000-8000-000000000005';
  booking constant uuid := '23000000-0000-4000-8000-000000000001';
  insert_refund constant text :=
    'INSERT INTO app.refunds (payment_id, payer_id, amount_cents) VALUES (%L, %L, %s)';
  insert_payment constant text :=
    'INSERT INTO app.payments (booking_id, payer_id, amount_cents, status) VALUES (%L, %L, 100, %L)';
BEGIN
  PERFORM pg_temp.expect_error(format(insert_refund, payment, player, 2600), '23514');
  PERFORM pg_temp.expect_error(format(insert_refund, payment, player, 2300), '23514');
  PERFORM pg_temp.expect_rows(format('INSERT INTO app.refunds (payment_id, payer_id, amount_cents, status)
    VALUES (%L, %L, 2600, ''failed'')', payment, player), 1);
  PERFORM pg_temp.expect_error(format('UPDATE app.refunds SET status = ''pending''
    WHERE payment_id = %L AND status = ''failed''', payment), '23514');
  PERFORM pg_temp.expect_error(format(insert_payment, booking, player, 'succeeded'), '23505');
  PERFORM pg_temp.expect_error(format(insert_payment, booking, other_player, 'processing'), '23503');
  PERFORM pg_temp.expect_rows(format(insert_payment, booking, player, 'requires_action'), 1);
  PERFORM pg_temp.expect_rows('UPDATE app.payments SET status = ''processing'' WHERE status = ''requires_action''', 1);
  PERFORM pg_temp.expect_denied('UPDATE app.payments SET amount_cents = 1, payer_id = gen_random_uuid()');
  PERFORM pg_temp.expect_denied('UPDATE app.payments SET amount_cents = 1 WHERE stripe_payment_intent_id = ''pi_test_taylor''');
  PERFORM pg_temp.expect_denied('UPDATE app.refunds SET amount_cents = 1');
  PERFORM pg_temp.expect_denied('UPDATE app.payouts SET amount_cents = 1');
  PERFORM pg_temp.expect_error('UPDATE app.payments SET stripe_payment_intent_id = ''pi_changed''
    WHERE stripe_payment_intent_id = ''pi_test_taylor''', '23514');
  PERFORM pg_temp.expect_error(format('UPDATE app.court_bookings SET split_payment_enabled = true WHERE id = %L',
    booking), '23514');
  PERFORM pg_temp.expect_rows(format('UPDATE app.court_bookings SET split_payment_enabled = true, total_cents = 2792
    WHERE id = %L', booking), 1);
  PERFORM pg_temp.expect_rows(format(insert_payment, booking, other_player, 'succeeded'), 1);
  PERFORM pg_temp.expect_error(format(insert_payment, booking, other_player, 'succeeded'), '23505');
  PERFORM pg_temp.expect_error(format(insert_payment, booking, other_player, 'processing'), '23514');
  PERFORM pg_temp.expect_rows(format('INSERT INTO app.payments (id, booking_id, payer_id, amount_cents, status)
    VALUES (%L, %L, %L, 100, ''failed'')', failed_payment, booking, other_player), 1);
  PERFORM pg_temp.expect_error(format(insert_refund, failed_payment, other_player, 50), '23514');
  PERFORM pg_temp.expect_error(format('UPDATE app.payments SET status = ''processing'' WHERE id = %L',
    failed_payment), '23514');
  PERFORM pg_temp.expect_error(format('UPDATE app.court_bookings SET total_cents = 2791 WHERE id = %L',
    booking), '23514');
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.payments WHERE booking_id = %L AND status = ''succeeded''',
    booking), 2);
  PERFORM pg_temp.expect_error(format('UPDATE app.court_bookings SET split_payment_enabled = false WHERE id = %L',
    booking), '23503');

  PERFORM pg_temp.expect_error(format('INSERT INTO app.idempotency_keys (user_id, operation, key, request_fingerprint)
    VALUES (%L, ''booking:create'', ''pilot-booking-key'', ''different-request'')', player), '23505');
  PERFORM pg_temp.expect_rows(format('INSERT INTO app.idempotency_keys (user_id, operation, key, request_fingerprint)
    VALUES (%L, ''booking:cancel:fixture'', ''pilot-booking-key'', ''cancel-fingerprint'')', player), 1);
  PERFORM pg_temp.expect_rows('UPDATE app.idempotency_keys
    SET completed_at = now(), response_status = 200, response_body = ''{}''
    WHERE operation = ''booking:create''', 1);
  PERFORM pg_temp.expect_rows('DELETE FROM app.idempotency_keys', 0);
  PERFORM pg_temp.expect_error('INSERT INTO app.payment_events (stripe_event_id, event_type)
    VALUES (''evt_test_taylor'', ''payment_intent.succeeded'')', '23505');
  PERFORM pg_temp.expect_rows(format('UPDATE app.court_bookings SET status = ''cancellation_pending'' WHERE id = %L', booking), 1);
  PERFORM pg_temp.expect_rows(format('UPDATE app.court_bookings SET status = ''confirmed'' WHERE id = %L', booking), 1);
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.booking_confirmation_outbox WHERE booking_id = %L', booking), 2);
  PERFORM pg_temp.expect_rows(format('UPDATE app.booking_confirmation_outbox SET status = ''skipped''
    WHERE booking_id = %L AND channel = ''push''', booking), 1);
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.booking_confirmation_outbox
    WHERE booking_id = %L AND channel = ''email'' AND status = ''pending''', booking), 1);
END;
$$;
\echo 'PASS: refund caps, payment ownership and uniqueness, event deduplication and confirmation replay'

DO $$
DECLARE
  player constant uuid := '00000000-0000-4000-8000-000000000001';
  coach constant uuid := '00000000-0000-4000-8000-000000000003';
  court constant uuid := '21000000-0000-4000-8000-000000000002';
  club constant uuid := '20000000-0000-4000-8000-000000000002';
  held_slot constant uuid := '22000000-0000-4000-8000-000000000006';
  booked_slot constant uuid := '22000000-0000-4000-8000-000000000003';
  hold_slot constant text := 'INSERT INTO app.court_holds
    (availability_id, club_id, court_id, player_id, starts_at, ends_at, expires_at)
    SELECT id, club_id, court_id, %L, starts_at, ends_at, %s FROM app.court_availability WHERE id = %L';
  book_slot constant text := 'INSERT INTO app.court_bookings
    (availability_id, club_id, court_id, player_id, starts_at, ends_at, status)
    SELECT id, club_id, court_id, %L, starts_at, ends_at, ''confirmed''
    FROM app.court_availability WHERE id = %L';
BEGIN
  PERFORM pg_temp.expect_error(format('INSERT INTO app.court_availability
    (club_id, court_id, starts_at, ends_at, price_cents)
    VALUES (%L, %L, ''2030-06-15 09:30-05'', ''2030-06-15 10:30-05'', 100)', club, court), '23P01');
  PERFORM pg_temp.expect_error(format(hold_slot, player, 'clock_timestamp() - interval ''1 minute''', held_slot), '23514');
  PERFORM pg_temp.expect_error(format('UPDATE app.court_holds SET expires_at = clock_timestamp()
    WHERE availability_id = %L AND status = ''active''', held_slot), '23514');
  PERFORM pg_temp.expect_error(format(hold_slot, player, 'starts_at - interval ''1 hour''', held_slot), '23P01');
  PERFORM pg_temp.expect_error(format(hold_slot, player, 'starts_at - interval ''1 hour''', booked_slot), '23P01');
  PERFORM pg_temp.expect_error(format(book_slot, player, held_slot), '23P01');
  PERFORM pg_temp.expect_error(format(book_slot, player, booked_slot), '23P01');
  PERFORM pg_temp.expect_error(format('INSERT INTO app.coach_classes
    (coach_id, club_id, court_id, title, starts_at, ends_at, max_players, status)
    VALUES (%L, %L, %L, ''Overlapping class'', ''2030-06-15 09:15-05'', ''2030-06-15 09:45-05'', 6, ''published'')',
    coach, club, court), '23P01');
  PERFORM pg_temp.expect_rows(format('INSERT INTO app.coach_lessons (coach_id, player_id, starts_at, ends_at, status)
    VALUES (%L, %L, ''2030-06-16 09:00-05'', ''2030-06-16 10:00-05'', ''confirmed'')', coach, player), 1);
  PERFORM pg_temp.expect_error(format('INSERT INTO app.coach_lessons (coach_id, player_id, starts_at, ends_at, status)
    VALUES (%L, %L, ''2030-06-16 09:30-05'', ''2030-06-16 10:30-05'', ''confirmed'')', coach, player), '23P01');
  PERFORM pg_temp.expect_error(format('INSERT INTO app.coach_lessons
    (coach_id, player_id, club_id, court_id, starts_at, ends_at, status)
    VALUES (%L, %L, %L, %L, ''2030-06-15 09:15-05'', ''2030-06-15 09:45-05'', ''confirmed'')',
    coach, player, club, court), '23P01');

  PERFORM pg_temp.expect_rows(format('UPDATE app.court_holds SET expires_at = clock_timestamp() + interval ''1 second''
    WHERE availability_id = %L AND status = ''active''', held_slot), 1);
  PERFORM pg_sleep(1.05);
  PERFORM pg_temp.expect_rows(format(hold_slot, player, 'starts_at - interval ''1 hour''', held_slot), 1);
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.court_holds WHERE availability_id = %L AND status = ''expired''',
    held_slot), 1);
  PERFORM pg_temp.expect_rows(format('UPDATE app.court_holds SET status = ''released''
    WHERE availability_id = %L AND status = ''active''', held_slot), 1);
  PERFORM pg_temp.expect_rows(format('INSERT INTO app.court_bookings
    (availability_id, club_id, court_id, player_id, starts_at, ends_at, expires_at)
    SELECT id, club_id, court_id, %L, starts_at, ends_at, clock_timestamp() + interval ''1 second''
    FROM app.court_availability WHERE id = %L', player, held_slot), 1);
  PERFORM pg_sleep(1.05);
  PERFORM pg_temp.expect_error(format('UPDATE app.court_bookings SET status = ''confirmed''
    WHERE availability_id = %L AND status = ''pending''', held_slot), '23514');
  PERFORM pg_temp.expect_rows(format(hold_slot, player, 'starts_at - interval ''1 hour''', held_slot), 1);
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.court_bookings
    WHERE availability_id = %L AND status = ''failed''', held_slot), 1);
END;
$$;
\echo 'PASS: overlapping reservations are rejected; expired holds and pending bookings can be replaced'

INSERT INTO app.coach_lessons (player_id, coach_id, starts_at, ends_at, notes)
VALUES ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003',
  '2024-06-17 09:00-05', '2024-06-17 10:00-05', 'Started lesson');
INSERT INTO app.coach_classes (id, coach_id, title, starts_at, ends_at, max_players, status, age_eligibility)
VALUES ('25000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000003',
  'Invite-only adults', '2030-06-20 13:00-05', '2030-06-20 14:00-05', 5, 'published', 'adult');

DO $$
DECLARE
  player constant uuid := '00000000-0000-4000-8000-000000000001';
  coach constant uuid := '00000000-0000-4000-8000-000000000003';
  class constant uuid := '25000000-0000-4000-8000-000000000004';
  lesson uuid;
  roster uuid;
BEGIN
  INSERT INTO app.coach_lessons (player_id, coach_id, starts_at, ends_at)
  VALUES (player, coach, '2030-06-20 15:00-05', '2030-06-20 16:00-05') RETURNING id INTO lesson;
  INSERT INTO app.class_rosters (class_id, player_id) VALUES (class, player) RETURNING id INTO roster;
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.booking_confirmation_outbox
    WHERE booking_id IN (%L, %L)', lesson, roster), 0);

  UPDATE app.coach_lessons SET status = 'confirmed' WHERE id = lesson;
  UPDATE app.class_rosters SET status = 'enrolled', enrolled_at = now() WHERE id = roster;
  UPDATE app.coach_lessons SET status = 'confirmed' WHERE id = lesson;
  UPDATE app.class_rosters SET status = 'enrolled' WHERE id = roster;
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.booking_confirmation_outbox
    WHERE booking_id = %L AND lesson_id = %L AND status = ''pending''', lesson, lesson), 2);
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.booking_confirmation_outbox
    WHERE booking_id = %L AND roster_id = %L AND status = ''pending''', roster, roster), 2);
END;
$$;
\echo 'PASS: lessons and class enrollments enqueue each confirmation channel once and only after confirmation'

DO $$
BEGIN
  PERFORM pg_temp.expect_denied('INSERT INTO app.class_rosters (class_id, player_id)
    VALUES (''25000000-0000-4000-8000-000000000004'', ''00000000-0000-4000-8000-000000000002'')');
  PERFORM pg_temp.expect_denied('INSERT INTO app.class_waitlists (class_id, player_id)
    VALUES (''25000000-0000-4000-8000-000000000004'', ''00000000-0000-4000-8000-000000000002'')');
END;
$$;

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';
DO $$
BEGIN
  PERFORM pg_temp.expect_error('UPDATE app.coach_lessons SET status = ''cancelled''
    WHERE notes = ''Started lesson''', '23514');
END;
$$;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000002';
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('UPDATE app.court_bookings SET status = ''cancelled''
    WHERE status = ''pending'' AND availability_id = ''22000000-0000-4000-8000-000000000002''', 1);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.court_bookings WHERE status = ''cancelled''
    AND cancelled_at >= transaction_timestamp()', 1);
  PERFORM pg_temp.expect_denied('INSERT INTO app.class_rosters (class_id, player_id)
    VALUES (''25000000-0000-4000-8000-000000000001'', ''00000000-0000-4000-8000-000000000002'')');
  PERFORM pg_temp.expect_denied('INSERT INTO app.class_waitlists (class_id, player_id)
    VALUES (''25000000-0000-4000-8000-000000000001'', ''00000000-0000-4000-8000-000000000002'')');
END;
$$;

SET LOCAL ROLE courtside_service;
DO $$
DECLARE
  player constant uuid := '00000000-0000-4000-8000-000000000001';
  club constant uuid := '20000000-0000-4000-8000-000000000002';
  court constant uuid := '21000000-0000-4000-8000-000000000002';
  starts timestamptz := clock_timestamp() + interval '1 second';
  slot uuid;
  booking uuid;
BEGIN
  INSERT INTO app.court_availability (club_id, court_id, starts_at, ends_at, price_cents)
  VALUES (club, court, starts, starts + interval '1 hour', 100) RETURNING id INTO slot;
  INSERT INTO app.court_bookings (availability_id, club_id, court_id, player_id, starts_at, ends_at, status)
  VALUES (slot, club, court, player, starts, starts + interval '1 hour', 'confirmed') RETURNING id INTO booking;
  UPDATE app.court_bookings SET status = 'cancellation_pending' WHERE id = booking;
  PERFORM pg_sleep_until(starts);
  PERFORM pg_temp.expect_rows(format('UPDATE app.court_bookings SET status = ''cancelled'' WHERE id = %L', booking), 1);
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.court_bookings WHERE id = %L AND cancelled_at >= starts_at',
    booking), 1);
  UPDATE app.court_bookings SET status = 'confirmed', cancelled_at = NULL WHERE id = booking;
  PERFORM pg_temp.expect_error(format('UPDATE app.court_bookings SET status = ''cancellation_pending'' WHERE id = %L',
    booking), '23514');
  PERFORM pg_temp.expect_error(format('UPDATE app.court_bookings SET status = ''cancelled'' WHERE id = %L',
    booking), '23514');
END;
$$;
\echo 'PASS: provider can finalize a timely booking cancellation after the slot starts'

INSERT INTO app.coach_classes (id, coach_id, title, starts_at, ends_at, max_players, status, is_public)
VALUES ('25000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000003',
  'Private review fixture', '2024-06-20 13:00-05', '2024-06-20 14:00-05', 5, 'published', false);
INSERT INTO app.class_rosters (class_id, player_id, status, enrolled_at)
VALUES ('25000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000001', 'enrolled', now());

SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_classes
    WHERE id = ''25000000-0000-4000-8000-000000000005'' AND NOT is_public', 1);
  PERFORM pg_temp.expect_denied('INSERT INTO app.coach_reviews (player_id, coach_id, class_id, rating)
    VALUES (''00000000-0000-4000-8000-000000000001'', ''00000000-0000-4000-8000-000000000003'',
      ''25000000-0000-4000-8000-000000000005'', 5)');
END;
$$;

SET LOCAL ROLE courtside_service;
UPDATE app.users SET is_minor = true WHERE id = '00000000-0000-4000-8000-000000000003';
UPDATE app.class_rosters SET status = 'attended' WHERE class_id = '25000000-0000-4000-8000-000000000005';
SET LOCAL ROLE courtside_app;
INSERT INTO app.coach_reviews (player_id, coach_id, class_id, rating)
VALUES ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003',
  '25000000-0000-4000-8000-000000000005', 5);
SET LOCAL ROLE courtside_service;
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_reviews
    WHERE class_id = ''25000000-0000-4000-8000-000000000005'' AND is_verified', 1);
END;
$$;
\echo 'PASS: invite-only class reviews are denied until attendance is recorded'
\echo 'PASS: enrolled players can earn verified reviews after their coach loses age eligibility'

UPDATE app.users SET is_minor = false WHERE id = '00000000-0000-4000-8000-000000000003';
UPDATE app.class_rosters SET status = 'cancelled'
WHERE class_id = '25000000-0000-4000-8000-000000000003' AND status = 'enrolled';
UPDATE app.class_waitlists SET status = 'expired'
WHERE class_id = '25000000-0000-4000-8000-000000000003';
UPDATE app.users SET is_minor = true WHERE id = '00000000-0000-4000-8000-000000000004';
UPDATE app.users SET age_screened_at = NULL WHERE id = '00000000-0000-4000-8000-000000000001';

SET LOCAL ROLE courtside_app;
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_classes
    WHERE id = ''25000000-0000-4000-8000-000000000003''', 0);
END;
$$;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000001';
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.coach_classes
    WHERE id = ''25000000-0000-4000-8000-000000000003''', 0);
  PERFORM pg_temp.expect_denied('INSERT INTO app.coach_lessons (player_id, coach_id, starts_at, ends_at)
    VALUES (''00000000-0000-4000-8000-000000000001'', ''00000000-0000-4000-8000-000000000003'',
      now() + interval ''1 day'', now() + interval ''1 day 1 hour'')');
END;
$$;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000004';
DO $$
BEGIN
  PERFORM pg_temp.expect_denied('UPDATE app.coach_classes SET status = ''published'', is_public = false
    WHERE id = ''25000000-0000-4000-8000-000000000002''');
END;
$$;

SET LOCAL ROLE courtside_service;
DELETE FROM app.user_roles WHERE role = 'coach' AND user_id = '00000000-0000-4000-8000-000000000003';
SET LOCAL ROLE courtside_app;
SET LOCAL app.current_user_id = '00000000-0000-4000-8000-000000000003';
DO $$
BEGIN
  PERFORM pg_temp.expect_rows('SELECT notes FROM app.coach_lessons', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_rosters', 0);
  PERFORM pg_temp.expect_rows('SELECT 1 FROM app.class_waitlists', 0);
  PERFORM pg_temp.expect_rows('UPDATE app.class_waitlists SET status = ''offered''', 0);
END;
$$;
\echo 'PASS: age gates, inactive venues, ended memberships and revoked coach access'

RESET ROLE;
INSERT INTO app.users (id, email) VALUES
  ('29000000-0000-4000-8000-000000000001', 'profile-init-player@example.test'),
  ('29000000-0000-4000-8000-000000000002', 'profile-init-no-role@example.test');

SET LOCAL ROLE courtside_service;
INSERT INTO app.user_roles (user_id, role) VALUES ('29000000-0000-4000-8000-000000000001', 'player');
DO $$
DECLARE
  player constant uuid := '29000000-0000-4000-8000-000000000001';
  non_player constant uuid := '29000000-0000-4000-8000-000000000002';
  init_profile constant text :=
    'INSERT INTO app.player_profiles (user_id, display_name, courtside_rating, rating_confidence)
     VALUES (%L, ''New Profile'', 1675.25, ''provisional'')';
BEGIN
  PERFORM pg_temp.expect_denied(format(init_profile, non_player));
  PERFORM pg_temp.expect_denied(format('INSERT INTO app.player_profiles (user_id, subscription_tier)
    VALUES (%L, ''grand_slam'')', player));
  PERFORM pg_temp.expect_rows(format(init_profile, player), 1);
  PERFORM pg_temp.expect_rows(format('SELECT 1 FROM app.player_profiles
    WHERE user_id = %L AND courtside_rating = 1675.25 AND rating_confidence = ''provisional''', player), 1);
END;
$$;
\echo 'PASS: service can initialize a profile and rating atomically only for a player'

ROLLBACK;
