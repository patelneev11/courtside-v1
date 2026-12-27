-- Makes the pilot fixtures usable in a running app. Sandbox databases only; requires 0001-0005
-- and seeds 0001-0003. Re-running adds nothing until the upcoming dates need topping up.
-- Set app.allow_demo_seed = 'true' in the loading session to opt in.
BEGIN;

DO $$
BEGIN
  IF current_setting('app.allow_demo_seed', true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Demo seed refused: set app.allow_demo_seed = ''true'' on a disposable database';
  END IF;
  IF EXISTS (SELECT FROM app.users WHERE lower(email) NOT LIKE '%@example.test') THEN
    RAISE EXCEPTION 'Demo seed refused: app.users has accounts outside @example.test';
  END IF;
END;
$$;

-- More pilot-city players and coaches.
INSERT INTO app.users (id, name, email, email_verified, age_screened_at) VALUES
  ('00000000-0000-4000-8000-000000000011', 'Alex Kim', 'alex@example.test', '2024-06-01', '2024-06-01'),
  ('00000000-0000-4000-8000-000000000012', 'Sofia Alvarez', 'sofia@example.test', '2024-06-01', '2024-06-01'),
  ('00000000-0000-4000-8000-000000000013', 'Devon Carter', 'devon@example.test', '2024-06-01', '2024-06-01'),
  ('00000000-0000-4000-8000-000000000014', 'Mei Tanaka', 'mei@example.test', '2024-06-01', '2024-06-01'),
  ('00000000-0000-4000-8000-000000000015', 'Omar Haddad', 'omar@example.test', '2024-06-01', '2024-06-01'),
  ('00000000-0000-4000-8000-000000000016', 'Grace Lindqvist', 'grace@example.test', '2024-06-01', '2024-06-01'),
  ('00000000-0000-4000-8000-000000000021', 'Sam Okafor', 'sam@example.test', '2024-06-01', '2024-06-01'),
  ('00000000-0000-4000-8000-000000000022', 'Priya Nair', 'priya@example.test', '2024-06-01', '2024-06-01')
ON CONFLICT DO NOTHING;

INSERT INTO app.user_roles (user_id, role) VALUES
  ('00000000-0000-4000-8000-000000000011', 'player'),
  ('00000000-0000-4000-8000-000000000012', 'player'),
  ('00000000-0000-4000-8000-000000000013', 'player'),
  ('00000000-0000-4000-8000-000000000014', 'player'),
  ('00000000-0000-4000-8000-000000000015', 'player'),
  ('00000000-0000-4000-8000-000000000016', 'player'),
  ('00000000-0000-4000-8000-000000000021', 'coach'),
  ('00000000-0000-4000-8000-000000000022', 'coach')
ON CONFLICT DO NOTHING;

INSERT INTO app.player_profiles (user_id, display_name, self_reported_utr, self_reported_ntrp, courtside_rating,
  dominant_hand, backhand_style, preferred_surface, home_city, home_state) VALUES
  ('00000000-0000-4000-8000-000000000011', 'Alex K.', 4.60, 3.5, 1400, 'right', 'two_handed', 'hard', 'Arlington Heights', 'IL'),
  ('00000000-0000-4000-8000-000000000012', 'Sofia A.', 6.40, 4.0, 1500, 'right', 'two_handed', 'hard', 'Schaumburg', 'IL'),
  ('00000000-0000-4000-8000-000000000013', 'Devon C.', 5.90, 4.0, 1500, 'right', 'two_handed', 'hard', 'Arlington Heights', 'IL'),
  ('00000000-0000-4000-8000-000000000014', 'Mei T.', 5.10, 3.5, 1500, 'right', 'two_handed', 'hard', 'Arlington Heights', 'IL'),
  ('00000000-0000-4000-8000-000000000015', 'Omar H.', 6.10, 4.0, 1500, 'right', 'two_handed', 'hard', 'Schaumburg', 'IL'),
  ('00000000-0000-4000-8000-000000000016', 'Grace L.', 7.30, 4.5, 1600, 'right', 'two_handed', 'hard', 'Schaumburg', 'IL')
ON CONFLICT DO NOTHING;

INSERT INTO app.partner_preferences (player_id, city, state, courtside_rating, is_active) VALUES
  ('00000000-0000-4000-8000-000000000011', 'Arlington Heights', 'IL', 1400, true),
  ('00000000-0000-4000-8000-000000000012', 'Schaumburg', 'IL', 1500, true),
  ('00000000-0000-4000-8000-000000000013', 'Arlington Heights', 'IL', 1500, true),
  ('00000000-0000-4000-8000-000000000014', 'Arlington Heights', 'IL', 1500, true),
  ('00000000-0000-4000-8000-000000000015', 'Schaumburg', 'IL', 1500, true),
  ('00000000-0000-4000-8000-000000000016', 'Schaumburg', 'IL', 1600, true)
ON CONFLICT DO NOTHING;

INSERT INTO app.coach_profiles (user_id, display_name, bio, certifications, playing_background,
  hourly_rate_cents, home_city, home_state, is_public) VALUES
  ('00000000-0000-4000-8000-000000000021', 'Sam O.', 'Match strategy and doubles for adult players.', '{USPTA}',
    'Former high school varsity coach.', 7000, 'Arlington Heights', 'IL', true),
  ('00000000-0000-4000-8000-000000000022', 'Priya N.', 'Serve and footwork training for competitive adults.', '{PTR}',
    'Former college doubles player.', 9500, 'Schaumburg', 'IL', true)
ON CONFLICT DO NOTHING;

-- Demo password for the adult accounts: courtside-demo-password
UPDATE app.users u SET password_hash = demo.hash
FROM (VALUES
  ('00000000-0000-4000-8000-000000000001', 'scrypt:396d528c2df90bdc15d9d6c71e10aa28:07d9eb489bd9ab5e6a9a326f15fb5f8fc2efe7ed48972d825a319f6e1b9163fc4b3fc8845404a2d90f12b64dcabd2df034dda21a61adcb8de35527e66b32a46a'),
  ('00000000-0000-4000-8000-000000000002', 'scrypt:19579f58f3e2e08f1f04048d135b1a3d:08ac1c88529e736ef53933893a010905362103f3e187c87dfaf354d97af9b254c17bd8c344585754bd8c9420d6bfb2ab2f8925659f9a42920c46ea162a64a1ac'),
  ('00000000-0000-4000-8000-000000000003', 'scrypt:8ca0453b546c95dfe0e482452ca301f5:2f6db262b57120387e9096d4b07358d3103ec593581cad68e17aa58ddcd7611d05bd9e781b432866c9fc062109a448444165f9fd7d220dfa233785e7a821f5f6'),
  ('00000000-0000-4000-8000-000000000004', 'scrypt:23c2cb801a5b2f5f06c484b87f16be13:97024acc8fbe16e1af3bd806f5258d4f069e6cf8fafb4237df0420c09f87fc2644b1bb6ae207764f38a2018a579abd61ce315e8b820a55a257f333397213b530'),
  ('00000000-0000-4000-8000-000000000011', 'scrypt:2a08e7221de98702ab38b6cdc009ada8:eb9684ebbf0a752154727c1fffb2d5bff655702b9226b2cf255abd6a2de8500df42a8a3cbd17402af4cccbcd93e60852aeb3c33c988961d848f72b30ede1b973'),
  ('00000000-0000-4000-8000-000000000012', 'scrypt:68b3381f89912902547884ec64fc6f82:17839b566c4a771e41f94addb93a1a315490f6f5b8f0ad5052a1b1057d93d9e0465181203fbf68a07b03faf2ef10f023db5c80a1bbcb72ed137e65c828ddf038'),
  ('00000000-0000-4000-8000-000000000013', 'scrypt:7bd84b641242c76082348270bdacfcd4:369a34718da13829110d8d2b403b147c866f54841c0247840e8b300f00fa7da90afbb1ee4d09391124c9b9a47fa5a3c26aa554d5ed366c754c94a5e14e8839f4'),
  ('00000000-0000-4000-8000-000000000014', 'scrypt:abdd8d3d3e36cdaabf6a425d9dabf927:ed04eca34bcb87779454bc0627484398cc40db920ee4a2943ff929b59f3c5e04fcf2e82b29bd1166cf26f5a37fc6cee129586c18ac91c2ab721035b12efa84c8'),
  ('00000000-0000-4000-8000-000000000015', 'scrypt:babdb451703bfb83fd8b1430ed1d3b10:8f4c3beae837bd7b84294a6f7f2f7f9328b2405d5292f2ba27788edd8f8e55afd4824688daa137797766329075a708e8a1d14bb32ac24e7238cf00eb2d957f2c'),
  ('00000000-0000-4000-8000-000000000016', 'scrypt:10c1d2ed5fb00d66104043e83a6aa2bf:71264906ba4535753b64720d9b5819e9e738f19bbaa77bfb17d817e2f18220e4801961366a78c85cae2e6c85788bcf77cbdbc8c3136e3708b0a6bf196126020e'),
  ('00000000-0000-4000-8000-000000000021', 'scrypt:0d924317bc54c64e4f029aa1359df534:3a0b8ca8d56370e7effb3c3e07c5ee30597a405947572eaf2c72b35e1007765b46c84d327040ed45508855509747161afd94ab37881953b8bd9e132e1ec07b83'),
  ('00000000-0000-4000-8000-000000000022', 'scrypt:7a6e038ff080e0f9c934ddeb4172d7fc:72cd1ea0d5587a3f01769816d7d787a42659901c64651e6333ef66a7e3f0a28b66da2a3daaa9dcd3d54481cfe7aa6ab5b912d9c562175259eca9012d4f685f07')
) demo(id, hash)
WHERE u.id = demo.id::uuid AND u.password_hash IS NULL;

-- Entitlements read the profile tier, so match it to the seeded subscriptions.
UPDATE app.player_profiles SET subscription_tier = 'masters'
WHERE user_id = '00000000-0000-4000-8000-000000000002' AND subscription_tier = 'qualis';
UPDATE app.coach_profiles SET subscription_tier = 'tour_pro_coach'
WHERE user_id = '00000000-0000-4000-8000-000000000003' AND subscription_tier = 'starter_coach';

INSERT INTO app.clubs (id, name, external_provider, external_club_id, address, city, state, zip,
  latitude, longitude, timezone, is_public) VALUES
  ('44000000-0000-4000-8000-000000000001', 'Arlington Heights Pilot Indoor', 'pilot', 'arlington-indoor',
    '4 Fixture Way', 'Arlington Heights', 'IL', '60004', 42.110900, -87.979100, 'America/Chicago', true),
  ('44000000-0000-4000-8000-000000000002', 'Hoffman Estates Pilot Courts', 'pilot', 'hoffman-estates',
    '5 Fixture Way', 'Hoffman Estates', 'IL', '60169', 42.042900, -88.079800, 'America/Chicago', true)
ON CONFLICT DO NOTHING;

INSERT INTO app.courts (id, club_id, name, surface, is_indoor, has_lights, external_court_id) VALUES
  ('44100000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000001', 'Indoor A', 'hard', true, true, 'a'),
  ('44100000-0000-4000-8000-000000000002', '44000000-0000-4000-8000-000000000001', 'Indoor B', 'hard', true, true, 'b'),
  ('44100000-0000-4000-8000-000000000003', '44000000-0000-4000-8000-000000000002', 'Court 1', 'hard', false, true, '1'),
  ('44100000-0000-4000-8000-000000000004', '44000000-0000-4000-8000-000000000002', 'Court 2', 'clay', false, true, '2')
ON CONFLICT DO NOTHING;

-- Inventory from today through the next 13 days, in club time. Ids are derived from the slot.
INSERT INTO app.court_availability (id, club_id, court_id, starts_at, ends_at, price_cents, external_slot_id)
SELECT overlay(overlay(md5('demo-court|' || c.id || '|' || day || '|' || hour) placing '4' from 13) placing '8' from 17)::uuid,
  c.club_id, c.id,
  (day + make_time(hour, 0, 0)) AT TIME ZONE 'America/Chicago',
  (day + make_time(hour + 1, 0, 0)) AT TIME ZONE 'America/Chicago',
  3200, 'demo-' || day || '-' || hour
FROM (SELECT (now() AT TIME ZONE 'America/Chicago')::date + n AS day FROM generate_series(0, 13) n) days
CROSS JOIN (VALUES (7), (10), (12), (14), (16), (18), (19)) hours(hour)
JOIN app.courts c ON c.id = '21000000-0000-4000-8000-000000000002' OR c.id::text LIKE '44100000-%'
WHERE (day + make_time(hour, 0, 0)) AT TIME ZONE 'America/Chicago' > now()
ON CONFLICT DO NOTHING;

INSERT INTO app.coach_openings (id, coach_id, club_id, starts_at, ends_at, rate_cents)
SELECT overlay(overlay(md5('demo-opening|' || coach_id || '|' || day || '|' || hour) placing '4' from 13) placing '8' from 17)::uuid,
  coach_id, club_id,
  (day + make_time(hour, 0, 0)) AT TIME ZONE 'America/Chicago',
  (day + make_time(hour + 1, 0, 0)) AT TIME ZONE 'America/Chicago',
  rate_cents
FROM (SELECT (now() AT TIME ZONE 'America/Chicago')::date + n AS day FROM generate_series(0, 13) n) days
CROSS JOIN (VALUES (9), (16)) hours(hour)
CROSS JOIN (VALUES
  ('00000000-0000-4000-8000-000000000003'::uuid, '20000000-0000-4000-8000-000000000002'::uuid, 8500),
  ('00000000-0000-4000-8000-000000000021'::uuid, '44000000-0000-4000-8000-000000000001'::uuid, 7000),
  ('00000000-0000-4000-8000-000000000022'::uuid, '20000000-0000-4000-8000-000000000002'::uuid, 9500)
) coaches(coach_id, club_id, rate_cents)
WHERE (day + make_time(hour, 0, 0)) AT TIME ZONE 'America/Chicago' > now()
ON CONFLICT DO NOTHING;

-- One upcoming court booking per demo player.
WITH wanted AS (
  SELECT player_id, (now() AT TIME ZONE 'America/Chicago')::date + 1 AS day, hour
  FROM (VALUES ('00000000-0000-4000-8000-000000000001'::uuid, 8),
    ('00000000-0000-4000-8000-000000000002'::uuid, 20)) players(player_id, hour)
  WHERE NOT EXISTS (SELECT FROM app.court_bookings b
    WHERE b.player_id = players.player_id AND b.confirmation_code LIKE 'demo-%' AND b.ends_at > now())
), slots AS (
  INSERT INTO app.court_availability (id, club_id, court_id, starts_at, ends_at, price_cents, status,
    external_slot_id)
  SELECT overlay(overlay(md5('demo-court|21000000-0000-4000-8000-000000000002|' || day || '|' || hour) placing '4' from 13) placing '8' from 17)::uuid,
    '20000000-0000-4000-8000-000000000002', '21000000-0000-4000-8000-000000000002',
    (day + make_time(hour, 0, 0)) AT TIME ZONE 'America/Chicago',
    (day + make_time(hour + 1, 0, 0)) AT TIME ZONE 'America/Chicago',
    3200, 'booked', 'demo-' || day || '-' || hour
  FROM wanted
  ON CONFLICT DO NOTHING
  RETURNING id, club_id, court_id, starts_at, ends_at, external_slot_id
)
INSERT INTO app.court_bookings (id, player_id, club_id, court_id, availability_id, starts_at, ends_at,
  status, subtotal_cents, total_cents, confirmation_code)
SELECT overlay(overlay(md5('demo-booking|' || s.external_slot_id) placing '4' from 13) placing '8' from 17)::uuid, w.player_id, s.club_id, s.court_id, s.id,
  s.starts_at, s.ends_at, 'confirmed', 3200, 3200, s.external_slot_id
FROM wanted w JOIN slots s ON s.external_slot_id = 'demo-' || w.day || '-' || w.hour;

INSERT INTO app.coach_lessons (id, coach_id, player_id, club_id, starts_at, ends_at, status,
  rate_cents, total_cents, notes)
SELECT overlay(overlay(md5('demo-lesson|' || day) placing '4' from 13) placing '8' from 17)::uuid, '00000000-0000-4000-8000-000000000003',
  '00000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002',
  (day + time '11:00') AT TIME ZONE 'America/Chicago',
  (day + time '12:00') AT TIME ZONE 'America/Chicago',
  'confirmed', 8500, 8500, 'Demo lesson: serve placement'
FROM (SELECT (now() AT TIME ZONE 'America/Chicago')::date + 2 AS day) next_lesson
WHERE NOT EXISTS (SELECT FROM app.coach_lessons
  WHERE notes = 'Demo lesson: serve placement' AND ends_at > now())
ON CONFLICT DO NOTHING;

-- Join codes stay the same. An ended class is kept as history and a new one takes over its code.
CREATE TEMPORARY TABLE demo_classes ON COMMIT DROP AS
SELECT id, coach_id, club_id, title, code, price_cents, is_public,
  ((now() AT TIME ZONE 'America/Chicago')::date + days + make_time(hour, 0, 0)) AT TIME ZONE 'America/Chicago' AS starts_at
FROM (VALUES
  ('45000000-0000-4000-8000-000000000001'::uuid, '00000000-0000-4000-8000-000000000003'::uuid, '20000000-0000-4000-8000-000000000002'::uuid,
    'Open Rally Clinic', 'demo-rally', 3000, true, 3, 13),
  ('45000000-0000-4000-8000-000000000002'::uuid, '00000000-0000-4000-8000-000000000003'::uuid, '20000000-0000-4000-8000-000000000002'::uuid,
    'Members Footwork Class', 'demo-footwork', 0, true, 4, 14),
  ('45000000-0000-4000-8000-000000000003'::uuid, '00000000-0000-4000-8000-000000000003'::uuid, '20000000-0000-4000-8000-000000000002'::uuid,
    'Invite-only Serve Lab', 'demo-invite', 2500, false, 5, 15),
  ('45000000-0000-4000-8000-000000000004'::uuid, '00000000-0000-4000-8000-000000000021'::uuid, '44000000-0000-4000-8000-000000000001'::uuid,
    'Doubles Strategy Night', 'demo-doubles', 2000, true, 3, 13),
  ('45000000-0000-4000-8000-000000000005'::uuid, '00000000-0000-4000-8000-000000000022'::uuid, '20000000-0000-4000-8000-000000000002'::uuid,
    'Serve Plus One Workshop', 'demo-serve', 4000, true, 6, 13)
) classes(id, coach_id, club_id, title, code, price_cents, is_public, days, hour);

UPDATE app.coach_classes c SET class_code = c.class_code || '-' || right(c.id::text, 12)
FROM demo_classes d WHERE c.class_code = d.code AND c.ends_at <= now();

INSERT INTO app.coach_classes (id, coach_id, club_id, title, class_code, starts_at, ends_at,
  max_players, age_eligibility, price_cents, status, is_public)
SELECT CASE WHEN EXISTS (SELECT FROM app.coach_classes c WHERE c.id = d.id)
    THEN ('45000000-0000-4000-8000-' || right(gen_random_uuid()::text, 12))::uuid ELSE id END,
  coach_id, club_id, title, code,
  starts_at, starts_at + interval '1 hour', 8, 'adult', price_cents, 'published', is_public
FROM demo_classes d
WHERE NOT EXISTS (SELECT FROM app.coach_classes c WHERE c.class_code = d.code);

INSERT INTO app.class_rosters (id, class_id, player_id, status, enrolled_at)
SELECT ('45100000-0000-4000-8000-' || right(id::text, 12))::uuid, id,
  '00000000-0000-4000-8000-000000000001', 'enrolled', now()
FROM app.coach_classes WHERE class_code = 'demo-footwork'
ON CONFLICT DO NOTHING;

-- A past rated match on a booked court, so city and club leaderboards have entries,
-- and an open match to schedule or report a score against.
INSERT INTO app.court_availability (id, club_id, court_id, starts_at, ends_at, price_cents, status,
  external_slot_id) VALUES
  ('42000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002',
    '21000000-0000-4000-8000-000000000002', '2025-05-10 11:00-05', '2025-05-10 12:00-05',
    3200, 'booked', 'demo-past-match')
ON CONFLICT DO NOTHING;

INSERT INTO app.court_bookings (id, player_id, club_id, court_id, availability_id, starts_at, ends_at,
  status, subtotal_cents, total_cents, confirmation_code) VALUES
  ('43000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000002', '21000000-0000-4000-8000-000000000002',
    '42000000-0000-4000-8000-000000000001', '2025-05-10 11:00-05', '2025-05-10 12:00-05',
    'confirmed', 3200, 3200, 'demo-past-match')
ON CONFLICT DO NOTHING;

INSERT INTO app.matches (id, source, player_a_id, player_b_id, status, court_booking_id, winner_id,
  confirmed_at) VALUES
  ('47000000-0000-4000-8000-000000000001', 'gauntlet', '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000002', 'confirmed', '43000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000001', '2030-06-06 12:00-05'),
  ('47000000-0000-4000-8000-000000000002', 'gauntlet', '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000002', 'unscheduled', NULL, NULL, NULL)
ON CONFLICT DO NOTHING;

INSERT INTO app.rating_history (player_id, match_id, algorithm_version, rating_before, rating_after,
  rated_matches, confidence) VALUES
  ('00000000-0000-4000-8000-000000000001', '47000000-0000-4000-8000-000000000001', 'elo-v1',
    1388.48, 1409.92, 2, 'provisional'),
  ('00000000-0000-4000-8000-000000000002', '47000000-0000-4000-8000-000000000001', 'elo-v1',
    1511.52, 1490.08, 2, 'provisional')
ON CONFLICT DO NOTHING;

UPDATE app.player_profiles p SET courtside_rating = demo.rating
FROM (VALUES ('00000000-0000-4000-8000-000000000001'::uuid, 1400, 1409.92),
  ('00000000-0000-4000-8000-000000000002'::uuid, 1500, 1490.08)) demo(user_id, seeded, rating)
WHERE p.user_id = demo.user_id AND p.courtside_rating = demo.seeded;

INSERT INTO app.leaderboard_settings (player_id, is_visible) VALUES
  ('00000000-0000-4000-8000-000000000001', true)
ON CONFLICT DO NOTHING;

-- A league open for enrollment, and one in play with this week's matches and standings.
INSERT INTO app.leagues (id, name, city, state, is_public) VALUES
  ('49000000-0000-4000-8000-000000000001', 'Schaumburg Open Singles League', 'Schaumburg', 'IL', true),
  ('49000000-0000-4000-8000-000000000002', 'Arlington Heights Evening Ladder', 'Arlington Heights', 'IL', true)
ON CONFLICT DO NOTHING;

INSERT INTO app.seasons (id, league_id, name, starts_on, ends_on, status) VALUES
  ('50000000-0000-4000-8000-000000000001', '49000000-0000-4000-8000-000000000001', 'Next season',
    current_date + 14, current_date + 63, 'enrolling'),
  ('50000000-0000-4000-8000-000000000002', '49000000-0000-4000-8000-000000000002', 'Current season',
    current_date - 14, current_date + 35, 'active')
ON CONFLICT DO NOTHING;

UPDATE app.seasons SET starts_on = current_date + 14, ends_on = current_date + 63
WHERE id = '50000000-0000-4000-8000-000000000001' AND starts_on <= current_date;

INSERT INTO app.divisions (id, season_id, name, format, level_min, level_max, is_junior, capacity) VALUES
  ('51000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 'Adult singles 3.0-3.5', 'singles', 3.0, 3.5, false, 16),
  ('51000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000001', 'Adult singles 3.5-4.0', 'singles', 3.5, 4.0, false, 16),
  ('51000000-0000-4000-8000-000000000003', '50000000-0000-4000-8000-000000000001', 'Adult singles 4.0-4.5', 'singles', 4.0, 4.5, false, 16),
  ('51000000-0000-4000-8000-000000000004', '50000000-0000-4000-8000-000000000002', 'Adult singles 3.5-4.5', 'singles', 3.5, 4.5, false, 16)
ON CONFLICT DO NOTHING;

INSERT INTO app.enrollments (division_id, player_id, status)
SELECT division_id::uuid, player_id::uuid, 'confirmed' FROM (VALUES
  ('51000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000014'), ('51000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000015'), ('51000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000016'),
  ('51000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000001'), ('51000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000002'),
  ('51000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000011'), ('51000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000012'),
  ('51000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000013'), ('51000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000014'),
  ('51000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000015'), ('51000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000016')
) entries(division_id, player_id)
ON CONFLICT DO NOTHING;

-- Week 1 is played. Week 3 is open now and moves forward if it lapses unplayed.
UPDATE app.seasons SET starts_on = current_date - 14, ends_on = current_date + 35
WHERE id = '50000000-0000-4000-8000-000000000002' AND starts_on + 21 <= current_date;

INSERT INTO app.weekly_pairings (id, division_id, week_number, player_a_id, player_b_id,
  window_starts_at, window_ends_at)
SELECT id::uuid, '51000000-0000-4000-8000-000000000004', week, a::uuid, b::uuid,
  (current_date - 14 + (week - 1) * 7)::timestamp AT TIME ZONE 'UTC',
  (current_date - 14 + week * 7)::timestamp AT TIME ZONE 'UTC'
FROM (VALUES
  ('52000000-0000-4000-8000-000000000001', 1, '00000000-0000-4000-8000-000000000013', '00000000-0000-4000-8000-000000000014'),
  ('52000000-0000-4000-8000-000000000002', 1, '00000000-0000-4000-8000-000000000015', '00000000-0000-4000-8000-000000000016'),
  ('52000000-0000-4000-8000-000000000003', 3, '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000011'),
  ('52000000-0000-4000-8000-000000000004', 3, '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000012')
) pairings(id, week, a, b)
WHERE NOT EXISTS (SELECT FROM app.weekly_pairings p WHERE p.id = pairings.id::uuid);

UPDATE app.weekly_pairings p SET
  window_starts_at = current_date::timestamp AT TIME ZONE 'UTC',
  window_ends_at = (current_date + 7)::timestamp AT TIME ZONE 'UTC'
FROM app.matches m WHERE m.pairing_id = p.id AND m.status = 'unscheduled'
  AND p.division_id = '51000000-0000-4000-8000-000000000004' AND p.window_ends_at <= now();

INSERT INTO app.matches (id, source, division_id, pairing_id, player_a_id, player_b_id, status,
  winner_id, confirmed_at)
SELECT v.id::uuid, 'league', p.division_id, p.id, p.player_a_id, p.player_b_id, v.status,
  CASE WHEN v.status = 'confirmed' THEN p.player_a_id END,
  CASE WHEN v.status = 'confirmed' THEN now() - interval '10 days' END
FROM (VALUES
  ('47000000-0000-4000-8000-000000000011', '52000000-0000-4000-8000-000000000001', 'confirmed'),
  ('47000000-0000-4000-8000-000000000012', '52000000-0000-4000-8000-000000000002', 'confirmed'),
  ('47000000-0000-4000-8000-000000000013', '52000000-0000-4000-8000-000000000003', 'unscheduled'),
  ('47000000-0000-4000-8000-000000000014', '52000000-0000-4000-8000-000000000004', 'unscheduled')
) v(id, pairing_id, status)
JOIN app.weekly_pairings p ON p.id = v.pairing_id::uuid
WHERE NOT EXISTS (SELECT FROM app.matches m WHERE m.id = v.id::uuid);

INSERT INTO app.match_score_confirmations (id, match_id, reported_by, sets, winner_id, status,
  responded_by, responded_at)
SELECT ('53' || substr(id::text, 3))::uuid, id, player_a_id,
  '[{"playerAGames": 6, "playerBGames": 4}, {"playerAGames": 6, "playerBGames": 3}]',
  winner_id, 'confirmed', player_b_id, confirmed_at
FROM app.matches WHERE id IN ('47000000-0000-4000-8000-000000000011', '47000000-0000-4000-8000-000000000012')
ON CONFLICT DO NOTHING;

INSERT INTO app.rating_history (player_id, match_id, algorithm_version, rating_before, rating_after,
  rated_matches, confidence) VALUES
  ('00000000-0000-4000-8000-000000000013', '47000000-0000-4000-8000-000000000011', 'elo-v1', 1500, 1516, 1, 'provisional'),
  ('00000000-0000-4000-8000-000000000014', '47000000-0000-4000-8000-000000000011', 'elo-v1', 1500, 1484, 1, 'provisional'),
  ('00000000-0000-4000-8000-000000000015', '47000000-0000-4000-8000-000000000012', 'elo-v1', 1500, 1520.4820799936924, 1, 'provisional'),
  ('00000000-0000-4000-8000-000000000016', '47000000-0000-4000-8000-000000000012', 'elo-v1', 1600, 1579.5179200063076, 1, 'provisional')
ON CONFLICT DO NOTHING;

INSERT INTO app.standings (division_id, player_id, wins, losses, points, sets_won, sets_lost,
  games_won, games_lost)
SELECT e.division_id, e.player_id,
  count(m.id) FILTER (WHERE m.winner_id = e.player_id),
  count(m.id) FILTER (WHERE m.winner_id <> e.player_id),
  count(m.id) FILTER (WHERE m.winner_id = e.player_id),
  2 * count(m.id) FILTER (WHERE m.winner_id = e.player_id),
  2 * count(m.id) FILTER (WHERE m.winner_id <> e.player_id),
  coalesce(sum(CASE WHEN m.winner_id = e.player_id THEN 12 ELSE 7 END) FILTER (WHERE m.id IS NOT NULL), 0),
  coalesce(sum(CASE WHEN m.winner_id = e.player_id THEN 7 ELSE 12 END) FILTER (WHERE m.id IS NOT NULL), 0)
FROM app.enrollments e LEFT JOIN app.matches m ON m.id IN ('47000000-0000-4000-8000-000000000011', '47000000-0000-4000-8000-000000000012')
  AND e.player_id IN (m.player_a_id, m.player_b_id)
WHERE e.division_id = '51000000-0000-4000-8000-000000000004'
GROUP BY e.division_id, e.player_id
ON CONFLICT DO NOTHING;

UPDATE app.player_profiles p SET courtside_rating = demo.rating
FROM (VALUES ('00000000-0000-4000-8000-000000000013'::uuid, 1500, 1516), ('00000000-0000-4000-8000-000000000014'::uuid, 1500, 1484), ('00000000-0000-4000-8000-000000000015'::uuid, 1500, 1520.4820799936924),
  ('00000000-0000-4000-8000-000000000016'::uuid, 1600, 1579.5179200063076)) demo(user_id, seeded, rating)
WHERE p.user_id = demo.user_id AND p.courtside_rating = demo.seeded;

-- Opponents waiting for a Gauntlet match, two in each demo player's city.
INSERT INTO app.gauntlet_runs (player_id)
SELECT player_id FROM (VALUES ('00000000-0000-4000-8000-000000000011'::uuid), ('00000000-0000-4000-8000-000000000012'::uuid), ('00000000-0000-4000-8000-000000000013'::uuid),
  ('00000000-0000-4000-8000-000000000015'::uuid)) waiting(player_id)
WHERE NOT EXISTS (SELECT FROM app.gauntlet_runs r
  WHERE r.player_id = waiting.player_id AND r.status IN ('matching', 'in_progress'));

INSERT INTO app.gauntlet_posts (id, author_id, kind, city, state, level_min, level_max, starts_at, ends_at)
SELECT id::uuid, author::uuid, kind, city, 'IL', 3.5, 4.5,
  now() + interval '3 days', now() + interval '3 days 2 hours'
FROM (VALUES
  ('54000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000011', 'rated', 'Arlington Heights'),
  ('54000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000012', 'hitting', 'Schaumburg')
) posts(id, author, kind, city)
ON CONFLICT DO NOTHING;

UPDATE app.gauntlet_posts SET starts_at = now() + interval '3 days', ends_at = now() + interval '3 days 2 hours'
WHERE id::text LIKE '54000000-%' AND ends_at <= now();

-- Morgan has consented and has a finished analysis. Taylor still sees the AI Coach consent step.
INSERT INTO app.consent_records (id, user_id, purpose, policy_version) VALUES
  ('41100000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 'health_data', 'pilot-1'),
  ('41100000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000002', 'video_analysis',
    'ai-coach-clip:v1'),
  ('41100000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000002', 'ai_coach_health_data',
    'ai-coach-clip:v1')
ON CONFLICT DO NOTHING;

INSERT INTO app.clips (id, user_id, consent_id, storage_key, content_type, size_bytes, duration_ms, status)
SELECT '41600000-0000-4000-8000-000000000001', user_id, id, 'demo/clips/forehand.mp4', 'video/mp4',
  1048576, 8000, 'ready'
FROM app.consent_records WHERE id = '41100000-0000-4000-8000-000000000002' AND revoked_at IS NULL
ON CONFLICT DO NOTHING;

INSERT INTO app.ai_coach_jobs (id, user_id, kind, clip_id, idempotency_key, status, deadline_at, finished_at)
SELECT '41700000-0000-4000-8000-000000000001', user_id, 'clip_analysis', id, 'demo-clip-job', 'succeeded',
  now() + interval '1 hour', now()
FROM app.clips c WHERE id = '41600000-0000-4000-8000-000000000001'
  AND NOT EXISTS (SELECT FROM app.ai_coach_jobs WHERE id = '41700000-0000-4000-8000-000000000001')
ON CONFLICT DO NOTHING;

INSERT INTO app.clip_analyses (job_id, clip_id, user_id, playstyle, summary, recommendations, hud)
SELECT id, clip_id, user_id, 'aggressive_baseliner', 'Early preparation; contact drifts late under pace.',
  '["Start the unit turn as the ball leaves the opponent''s strings.", "Finish over the opposite shoulder."]',
  '{"durationMs": 8000,
    "frames": [
      {"offsetMs": 1000, "points": [{"landmark": "right_shoulder", "x": 0.42, "y": 0.35},
          {"landmark": "right_wrist", "x": 0.3, "y": 0.52}],
        "angles": [{"joint": "right_elbow", "degrees": 118}], "racketHeadSpeedMps": null},
      {"offsetMs": 2400, "points": [{"landmark": "right_shoulder", "x": 0.47, "y": 0.34},
          {"landmark": "right_wrist", "x": 0.61, "y": 0.48}],
        "angles": [{"joint": "right_elbow", "degrees": 152}], "racketHeadSpeedMps": 24.5}],
    "markers": [{"offsetMs": 1000, "phase": "unit_turn"}, {"offsetMs": 2400, "phase": "contact"},
      {"offsetMs": 3200, "phase": "follow_through"}]}'
FROM app.ai_coach_jobs
WHERE id = '41700000-0000-4000-8000-000000000001' AND clip_id IS NOT NULL AND deleted_at IS NULL
ON CONFLICT DO NOTHING;

-- Recent activity, dated from the first load.
INSERT INTO app.session_logs (id, player_id, session_type, starts_at, ends_at)
SELECT id, player_id, kind, now() - age, now() - age + interval '1 hour'
FROM (VALUES
  ('41200000-0000-4000-8000-000000000001'::uuid, '00000000-0000-4000-8000-000000000001'::uuid,
    'practice', interval '2 days'),
  ('41200000-0000-4000-8000-000000000002'::uuid, '00000000-0000-4000-8000-000000000001'::uuid,
    'drill', interval '5 days'),
  ('41200000-0000-4000-8000-000000000003'::uuid, '00000000-0000-4000-8000-000000000002'::uuid,
    'match', interval '1 day'),
  ('41200000-0000-4000-8000-000000000004'::uuid, '00000000-0000-4000-8000-000000000002'::uuid,
    'fitness', interval '4 days'),
  ('41200000-0000-4000-8000-000000000005'::uuid, '00000000-0000-4000-8000-000000000001'::uuid,
    'match', interval '8 days'),
  ('41200000-0000-4000-8000-000000000006'::uuid, '00000000-0000-4000-8000-000000000001'::uuid,
    'fitness', interval '11 days'),
  ('41200000-0000-4000-8000-000000000007'::uuid, '00000000-0000-4000-8000-000000000002'::uuid,
    'practice', interval '9 days')
) sessions(id, player_id, kind, age)
ON CONFLICT DO NOTHING;

INSERT INTO app.session_health_metrics (session_id, player_id, provider, distance_meters, active_calories)
SELECT id, player_id, 'apple_health', 2400, 450 FROM app.session_logs s
WHERE id::text LIKE '41200000-%' AND EXISTS (SELECT FROM app.consent_records r
  WHERE r.user_id = s.player_id AND r.purpose = 'health_data' AND r.revoked_at IS NULL)
ON CONFLICT DO NOTHING;

INSERT INTO app.feed_posts (id, author_id, body, visibility) VALUES
  ('41300000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002',
    'Looking for a hitting partner in Schaumburg this week.', 'public'),
  ('41300000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001',
    'Solid serve practice today.', 'public'),
  ('41300000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000011',
    'Waiting on a Gauntlet match in Arlington Heights. Who is in?', 'public'),
  ('41300000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000022',
    'Two spots left in the Serve Plus One Workshop this week.', 'public'),
  ('41300000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000016',
    'Great week one in the Evening Ladder.', 'public')
ON CONFLICT DO NOTHING;

INSERT INTO app.kudos (post_id, user_id) VALUES
  ('41300000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('41300000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000002')
ON CONFLICT DO NOTHING;

INSERT INTO app.feed_comments (id, post_id, author_id, body) VALUES
  ('41400000-0000-4000-8000-000000000001', '41300000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000001', 'I can do Thursday evening.')
ON CONFLICT DO NOTHING;

COMMIT;
