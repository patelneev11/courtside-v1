-- Makes the pilot fixtures usable in a running app. Sandbox databases only; requires 0001-0005
-- and seeds 0001-0003. Re-running adds nothing until the upcoming dates need topping up.
BEGIN;

-- Demo password for the four adult accounts: courtside-demo-password
UPDATE app.users
SET password_hash = 'scrypt:636f75727473696465646d6f73656564:4d6d16710e586e188a047de2a19b36f66c110435a2a502760535aaf6d9424720f05f4d0fdfe45bef6d9c862f6c56cc212c42e4e5503b1bed02d3294b1fcbfb00'
WHERE password_hash IS NULL AND id IN (
  '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002',
  '00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000004'
);

-- Entitlements read the profile tier, so match it to the seeded subscriptions.
UPDATE app.player_profiles SET subscription_tier = 'masters'
WHERE user_id = '00000000-0000-4000-8000-000000000002' AND subscription_tier = 'qualis';
UPDATE app.coach_profiles SET subscription_tier = 'tour_pro_coach'
WHERE user_id = '00000000-0000-4000-8000-000000000003' AND subscription_tier = 'starter_coach';

-- Upcoming inventory for the next 13 days, in club time. Ids are derived from the slot.
INSERT INTO app.court_availability (id, club_id, court_id, starts_at, ends_at, price_cents, external_slot_id)
SELECT overlay(overlay(md5('demo-court|' || day || '|' || hour) placing '4' from 13) placing '8' from 17)::uuid,
  '20000000-0000-4000-8000-000000000002', '21000000-0000-4000-8000-000000000002',
  (day + make_time(hour, 0, 0)) AT TIME ZONE 'America/Chicago',
  (day + make_time(hour + 1, 0, 0)) AT TIME ZONE 'America/Chicago',
  3200, 'demo-' || day || '-' || hour
FROM (SELECT (now() AT TIME ZONE 'America/Chicago')::date + n AS day FROM generate_series(1, 13) n) days
CROSS JOIN (VALUES (10), (12), (18)) hours(hour)
ON CONFLICT DO NOTHING;

INSERT INTO app.coach_openings (id, coach_id, club_id, starts_at, ends_at, rate_cents)
SELECT overlay(overlay(md5('demo-opening|' || day || '|' || hour) placing '4' from 13) placing '8' from 17)::uuid,
  '00000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000002',
  (day + make_time(hour, 0, 0)) AT TIME ZONE 'America/Chicago',
  (day + make_time(hour + 1, 0, 0)) AT TIME ZONE 'America/Chicago',
  8500
FROM (SELECT (now() AT TIME ZONE 'America/Chicago')::date + n AS day FROM generate_series(1, 13) n) days
CROSS JOIN (VALUES (9), (16)) hours(hour)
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
  SELECT overlay(overlay(md5('demo-court|' || day || '|' || hour) placing '4' from 13) placing '8' from 17)::uuid,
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

-- Classes keep their ids and join codes, and move forward once they have ended.
CREATE TEMPORARY TABLE demo_classes ON COMMIT DROP AS
SELECT id, title, code, price_cents, is_public,
  ((now() AT TIME ZONE 'America/Chicago')::date + days + time '13:00') AT TIME ZONE 'America/Chicago' AS starts_at
FROM (VALUES
  ('45000000-0000-4000-8000-000000000001'::uuid, 'Open Rally Clinic', 'demo-rally', 3000, true, 3),
  ('45000000-0000-4000-8000-000000000002'::uuid, 'Members Footwork Class', 'demo-footwork', 0, true, 4),
  ('45000000-0000-4000-8000-000000000003'::uuid, 'Invite-only Serve Lab', 'demo-invite', 2500, false, 5)
) classes(id, title, code, price_cents, is_public, days);

UPDATE app.coach_classes c SET starts_at = d.starts_at, ends_at = d.starts_at + interval '1 hour'
FROM demo_classes d WHERE c.id = d.id AND c.ends_at <= now();

INSERT INTO app.coach_classes (id, coach_id, club_id, title, class_code, starts_at, ends_at,
  max_players, age_eligibility, price_cents, status, is_public)
SELECT id, '00000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000002', title, code,
  starts_at, starts_at + interval '1 hour', 8, 'adult', price_cents, 'published', is_public
FROM demo_classes d
WHERE NOT EXISTS (SELECT FROM app.coach_classes c WHERE c.id = d.id);

INSERT INTO app.class_rosters (id, class_id, player_id, status, enrolled_at) VALUES
  ('45100000-0000-4000-8000-000000000001', '45000000-0000-4000-8000-000000000002',
    '00000000-0000-4000-8000-000000000001', 'enrolled', now())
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
    'fitness', interval '4 days')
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
    'Solid serve practice today.', 'public')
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
