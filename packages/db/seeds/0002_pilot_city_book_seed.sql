BEGIN;

UPDATE app.users SET age_screened_at = '2024-06-01 00:00+00'
WHERE age_screened_at IS NULL AND NOT is_minor AND id IN (
  '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002',
  '00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000004'
);

INSERT INTO app.clubs (id, name, external_provider, external_club_id, address, city, state, zip,
  latitude, longitude, timezone, is_public, external_booking_url, adapter_config) VALUES
  ('20000000-0000-4000-8000-000000000001', 'Arlington Pilot Tennis', 'pilot', 'arlington',
    '1 Fixture Way', 'Arlington Heights', 'IL', '60005', 42.088400, -87.980600, 'America/Chicago', true,
    'https://arlington.example.test/book', '{"location":"arlington"}'),
  ('20000000-0000-4000-8000-000000000002', 'Schaumburg Pilot Racquet', 'pilot', 'schaumburg',
    '2 Fixture Way', 'Schaumburg', 'IL', '60193', 42.033400, -88.083400, 'America/Chicago', true, NULL, '{}'),
  ('20000000-0000-4000-8000-000000000003', 'Palatine Pilot Tennis', 'pilot', 'palatine',
    '3 Fixture Way', 'Palatine', 'IL', '60067', 42.110300, -88.034200, 'America/Chicago', false, NULL, '{}')
ON CONFLICT DO NOTHING;

INSERT INTO app.courts (id, club_id, name, surface, is_indoor, has_lights, external_court_id, is_active)
VALUES
  ('21000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001',
    'Court 1', 'hard', false, true, 'court-1', true),
  ('21000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002',
    'Indoor 1', 'hard', true, true, 'indoor-1', true),
  ('21000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000003',
    'Court 1', 'clay', false, false, 'court-1', true),
  ('21000000-0000-4000-8000-000000000004', '20000000-0000-4000-8000-000000000001',
    'Court 2', 'hard', false, true, 'court-2', false)
ON CONFLICT DO NOTHING;

INSERT INTO app.coach_openings (id, coach_id, club_id, court_id, starts_at, ends_at, rate_cents) VALUES
  ('21100000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003',
    '20000000-0000-4000-8000-000000000001', '21000000-0000-4000-8000-000000000001',
    '2030-06-17 10:00-05', '2030-06-17 11:00-05', 8500)
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.court_availability (id, club_id, court_id, starts_at, ends_at, price_cents, status,
  external_slot_id) VALUES
  ('22000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001',
    '21000000-0000-4000-8000-000000000001', '2030-06-15 09:00-05', '2030-06-15 10:00-05',
    2400, 'booked', 'arlington-0900'),
  ('22000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001',
    '21000000-0000-4000-8000-000000000001', '2030-06-15 10:00-05', '2030-06-15 11:00-05',
    2400, 'open', 'arlington-1000'),
  ('22000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000002',
    '21000000-0000-4000-8000-000000000002', '2030-06-15 09:00-05', '2030-06-15 10:00-05',
    3200, 'booked', 'schaumburg-0900'),
  ('22000000-0000-4000-8000-000000000004', '20000000-0000-4000-8000-000000000003',
    '21000000-0000-4000-8000-000000000003', '2030-06-15 09:00-05', '2030-06-15 10:00-05',
    2600, 'open', 'palatine-0900'),
  ('22000000-0000-4000-8000-000000000005', '20000000-0000-4000-8000-000000000001',
    '21000000-0000-4000-8000-000000000004', '2030-06-15 09:00-05', '2030-06-15 10:00-05',
    2400, 'open', 'arlington-court2-0900'),
  ('22000000-0000-4000-8000-000000000006', '20000000-0000-4000-8000-000000000002',
    '21000000-0000-4000-8000-000000000002', '2030-06-15 10:00-05', '2030-06-15 11:00-05',
    3200, 'held', 'schaumburg-1000')
ON CONFLICT DO NOTHING;

INSERT INTO app.court_holds (id, player_id, club_id, court_id, availability_id, starts_at,
  ends_at, status, expires_at, external_hold_id) VALUES
  ('22100000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000001', '21000000-0000-4000-8000-000000000001',
    '22000000-0000-4000-8000-000000000001', '2030-06-15 09:00-05', '2030-06-15 10:00-05',
    'converted', '2030-06-14 09:15-05', 'pilot-hold-1'),
  ('22100000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000002',
    '20000000-0000-4000-8000-000000000002', '21000000-0000-4000-8000-000000000002',
    '22000000-0000-4000-8000-000000000006', '2030-06-15 10:00-05', '2030-06-15 11:00-05',
    'active', '2030-06-14 10:15-05', 'pilot-hold-2')
ON CONFLICT DO NOTHING;

INSERT INTO app.court_bookings (id, player_id, club_id, court_id, availability_id, hold_id, starts_at,
  ends_at, status, subtotal_cents, platform_fee_cents, total_cents, confirmation_code) VALUES
  ('23000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000001', '21000000-0000-4000-8000-000000000001',
    '22000000-0000-4000-8000-000000000001', '22100000-0000-4000-8000-000000000001',
    '2030-06-15 09:00-05', '2030-06-15 10:00-05',
    'confirmed', 2400, 192, 2592, 'pilot-booking-1'),
  ('23000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000002',
    '20000000-0000-4000-8000-000000000002', '21000000-0000-4000-8000-000000000002',
    '22000000-0000-4000-8000-000000000003', NULL, '2030-06-15 09:00-05', '2030-06-15 10:00-05',
    'confirmed', 3200, 256, 3456, 'pilot-booking-2')
ON CONFLICT DO NOTHING;

INSERT INTO app.coach_lessons (id, coach_id, player_id, club_id, court_id, starts_at, ends_at,
  status, rate_cents, platform_fee_cents, total_cents) VALUES
  ('24000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003',
    '00000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001',
    '21000000-0000-4000-8000-000000000001', '2024-06-15 11:00-05', '2024-06-15 12:00-05',
    'completed', 8500, 680, 9180),
  ('24000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000004',
    '00000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002',
    '21000000-0000-4000-8000-000000000002', '2024-06-15 11:00-05', '2024-06-15 12:00-05',
    'completed', 7500, 600, 8100)
ON CONFLICT DO NOTHING;

INSERT INTO app.coach_classes (id, coach_id, club_id, court_id, title, class_code, starts_at,
  ends_at, recurrence_rule, max_players, age_eligibility, price_cents, status, is_public) VALUES
  ('25000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003',
    '20000000-0000-4000-8000-000000000001', '21000000-0000-4000-8000-000000000001',
    'Saturday Rally Clinic', 'pilot-rally', '2030-06-15 13:00-05', '2030-06-15 14:00-05',
    NULL, 6, 'all_ages', 3000, 'published', true),
  ('25000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000004',
    '20000000-0000-4000-8000-000000000002', '21000000-0000-4000-8000-000000000002',
    'Doubles Clinic Draft', 'pilot-doubles', '2030-06-15 13:00-05', '2030-06-15 14:00-05',
    NULL, 8, 'adult', 2800, 'draft', true),
  ('25000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000003',
    '20000000-0000-4000-8000-000000000003', '21000000-0000-4000-8000-000000000003',
    'Invite-only Junior Clinic', 'pilot-invite', '2030-06-15 14:00-05', '2030-06-15 15:00-05',
    NULL, 6, 'all_ages', 2500, 'published', false)
ON CONFLICT DO NOTHING;

INSERT INTO app.class_rosters (id, class_id, player_id, status, enrolled_at) VALUES
  ('25100000-0000-4000-8000-000000000001', '25000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000001', 'enrolled', '2030-06-01 09:00-05'),
  ('25100000-0000-4000-8000-000000000002', '25000000-0000-4000-8000-000000000003',
    '00000000-0000-4000-8000-000000000002', 'enrolled', '2030-06-01 10:00-05')
ON CONFLICT DO NOTHING;

INSERT INTO app.class_waitlists (class_id, player_id, position) VALUES
  ('25000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 1)
ON CONFLICT DO NOTHING;

INSERT INTO app.subscriptions (id, user_id, audience, tier, billing_interval, status,
  stripe_customer_id, stripe_subscription_id, stripe_price_id) VALUES
  ('26000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001',
    'player', 'qualis', NULL, 'active', NULL, NULL, NULL),
  ('26000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000002',
    'player', 'masters', 'month', 'active', 'cus_test_morgan', 'sub_test_morgan', 'price_test_masters'),
  ('26000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000003',
    'coach', 'tour_pro_coach', 'month', 'active', 'cus_test_jordan', 'sub_test_jordan', 'price_test_tour_pro')
ON CONFLICT DO NOTHING;

INSERT INTO app.payments (id, payer_id, booking_id, amount_cents, platform_fee_cents,
  stripe_fee_cents, status, stripe_payment_intent_id, stripe_checkout_session_id, stripe_charge_id)
VALUES
  ('27000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001',
    '23000000-0000-4000-8000-000000000001', 2592, 192, 105, 'succeeded',
    'pi_test_taylor', 'cs_test_taylor', 'ch_test_taylor'),
  ('27000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000002',
    '23000000-0000-4000-8000-000000000002', 3456, 256, 130, 'succeeded',
    'pi_test_morgan', 'cs_test_morgan', 'ch_test_morgan')
ON CONFLICT DO NOTHING;

INSERT INTO app.payouts (id, coach_id, amount_cents, platform_commission_cents, status,
  stripe_connect_account_id, stripe_transfer_id, stripe_payout_id, period_start, period_end,
  paid_at) VALUES
  ('28000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003',
    8253, 0, 'paid', 'acct_test_jordan', 'tr_test_jordan', 'po_test_jordan',
    '2030-06-15 00:00-05', '2030-06-22 00:00-05', '2030-06-22 12:00-05'),
  ('28000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000004',
    6485, 750, 'pending', 'acct_test_riley', NULL, NULL,
    '2030-06-15 00:00-05', '2030-06-22 00:00-05', NULL)
ON CONFLICT DO NOTHING;

INSERT INTO app.refunds (id, payment_id, payer_id, amount_cents, status, reason, stripe_refund_id)
VALUES
  ('27100000-0000-4000-8000-000000000001', '27000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000001', 300, 'succeeded', 'Pilot credit', 're_test_taylor'),
  ('27100000-0000-4000-8000-000000000002', '27000000-0000-4000-8000-000000000002',
    '00000000-0000-4000-8000-000000000002', 500, 'pending', 'Pilot credit', NULL)
ON CONFLICT DO NOTHING;

INSERT INTO app.coach_reviews (id, coach_id, player_id, lesson_id, rating, comment, is_public)
VALUES
  ('28100000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003',
    '00000000-0000-4000-8000-000000000001', '24000000-0000-4000-8000-000000000001',
    5, 'Helpful serve drills.', true),
  ('28100000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000004',
    '00000000-0000-4000-8000-000000000002', '24000000-0000-4000-8000-000000000002',
    4, 'Good doubles practice.', false)
ON CONFLICT DO NOTHING;

INSERT INTO app.idempotency_keys (user_id, operation, key, request_fingerprint) VALUES
  ('00000000-0000-4000-8000-000000000001', 'booking:create', 'pilot-booking-key', 'pilot-booking-fingerprint')
ON CONFLICT DO NOTHING;

INSERT INTO app.payment_events (stripe_event_id, event_type, payment_id) VALUES
  ('evt_test_taylor', 'payment_intent.succeeded', '27000000-0000-4000-8000-000000000001')
ON CONFLICT DO NOTHING;

INSERT INTO app.player_bag_items (id, user_id, item_type, brand, model, string_setup,
  string_tension_lbs, is_primary) VALUES
  ('29000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001',
    'racket', 'Pilot Racquets', 'Baseline 100', 'Multifilament 16', 52, true),
  ('29000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000002',
    'racket', 'Pilot Racquets', 'Control 98', 'Polyester 17', 48, true)
ON CONFLICT DO NOTHING;

COMMIT;
