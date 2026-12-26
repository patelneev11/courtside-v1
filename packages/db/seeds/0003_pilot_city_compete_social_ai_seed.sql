BEGIN;

INSERT INTO app.leagues (id, name, city, state, is_public) VALUES
  ('30000000-0000-4000-8000-000000000001', 'Northwest Suburbs Flex League', 'Arlington Heights', 'IL', true)
ON CONFLICT DO NOTHING;

INSERT INTO app.seasons (id, league_id, name, starts_on, ends_on, status) VALUES
  ('30100000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001',
    'Summer 2030', '2030-06-03', '2030-07-22', 'enrolling')
ON CONFLICT DO NOTHING;

INSERT INTO app.divisions (id, season_id, name, format, level_min, level_max, is_junior, capacity) VALUES
  ('30200000-0000-4000-8000-000000000001', '30100000-0000-4000-8000-000000000001',
    'Adult singles 3.5-4.0', 'singles', 3.5, 4.0, false, 16),
  ('30200000-0000-4000-8000-000000000002', '30100000-0000-4000-8000-000000000001',
    'Junior singles 2.5-3.5', 'singles', 2.5, 3.5, true, 8)
ON CONFLICT DO NOTHING;

INSERT INTO app.enrollments (division_id, player_id, status) VALUES
  ('30200000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'confirmed'),
  ('30200000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 'confirmed')
ON CONFLICT DO NOTHING;

INSERT INTO app.weekly_pairings (id, division_id, week_number, player_a_id, player_b_id,
  window_starts_at, window_ends_at) VALUES
  ('30300000-0000-4000-8000-000000000001', '30200000-0000-4000-8000-000000000001', 1,
    '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002',
    '2030-06-03 00:00-05', '2030-06-10 00:00-05')
ON CONFLICT DO NOTHING;

INSERT INTO app.matches (id, source, division_id, pairing_id, player_a_id, player_b_id, status,
  winner_id, confirmed_at) VALUES
  ('30400000-0000-4000-8000-000000000001', 'league', '30200000-0000-4000-8000-000000000001',
    '30300000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000002', 'confirmed', '00000000-0000-4000-8000-000000000002',
    '2030-06-05 12:00-05'),
  ('30400000-0000-4000-8000-000000000002', 'casual', NULL, NULL,
    '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 'scheduled',
    NULL, NULL)
ON CONFLICT DO NOTHING;

INSERT INTO app.match_score_confirmations (id, match_id, reported_by, sets, winner_id, status,
  responded_by, responded_at) VALUES
  ('30500000-0000-4000-8000-000000000001', '30400000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000001', '[[4,6],[3,6]]', '00000000-0000-4000-8000-000000000002',
    'confirmed', '00000000-0000-4000-8000-000000000002', '2030-06-05 12:00-05')
ON CONFLICT DO NOTHING;

INSERT INTO app.standings (division_id, player_id, wins, losses, points, sets_won, sets_lost,
  games_won, games_lost, rank) VALUES
  ('30200000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 1, 0, 3, 2, 0, 12, 7, 1),
  ('30200000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 0, 1, 1, 0, 2, 7, 12, 2)
ON CONFLICT DO NOTHING;

INSERT INTO app.playoff_brackets (id, division_id, size) VALUES
  ('30600000-0000-4000-8000-000000000001', '30200000-0000-4000-8000-000000000001', 2)
ON CONFLICT DO NOTHING;

INSERT INTO app.playoff_bracket_matches (bracket_id, round, slot, player_a_id, player_b_id) VALUES
  ('30600000-0000-4000-8000-000000000001', 1, 1, '00000000-0000-4000-8000-000000000002',
    '00000000-0000-4000-8000-000000000001')
ON CONFLICT DO NOTHING;

INSERT INTO app.gauntlet_runs (id, player_id) VALUES
  ('30700000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002')
ON CONFLICT DO NOTHING;

INSERT INTO app.gauntlet_posts (id, author_id, kind, city, state, level_min, level_max, starts_at, ends_at) VALUES
  ('30800000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'rated',
    'Arlington Heights', 'IL', 3.5, 4.0, '2030-06-16 09:00-05', '2030-06-16 11:00-05')
ON CONFLICT DO NOTHING;

INSERT INTO app.gauntlet_entries (post_id, player_id, run_id) VALUES
  ('30800000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002',
    '30700000-0000-4000-8000-000000000001')
ON CONFLICT DO NOTHING;

INSERT INTO app.partner_preferences (player_id, city, state, latitude, longitude, is_active) VALUES
  ('00000000-0000-4000-8000-000000000001', 'Arlington Heights', 'IL', 42.09, -87.98, true),
  ('00000000-0000-4000-8000-000000000002', 'Schaumburg', 'IL', 42.03, -88.08, true)
ON CONFLICT DO NOTHING;

INSERT INTO app.partner_suggestions (player_id, candidate_id, score, reasons, expires_at) VALUES
  ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 0.820,
    '{"rating_gap": 100, "distance_miles": 7}', '2030-07-01 00:00-05')
ON CONFLICT DO NOTHING;

INSERT INTO app.partner_requests (id, requester_id, recipient_id) VALUES
  ('30900000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000002')
ON CONFLICT DO NOTHING;

INSERT INTO app.rating_history (player_id, match_id, algorithm_version, rating_before, rating_after,
  rated_matches, confidence) VALUES
  ('00000000-0000-4000-8000-000000000001', '30400000-0000-4000-8000-000000000001', 'elo-v1',
    1400, 1388.48, 1, 'provisional'),
  ('00000000-0000-4000-8000-000000000002', '30400000-0000-4000-8000-000000000001', 'elo-v1',
    1500, 1511.52, 1, 'provisional')
ON CONFLICT DO NOTHING;

INSERT INTO app.honor_ratings (match_id, rater_id, ratee_id, score) VALUES
  ('30400000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002',
    '00000000-0000-4000-8000-000000000001', 5)
ON CONFLICT DO NOTHING;

-- Morgan has enough ratings to show an average; Taylor does not.
INSERT INTO app.honor_scores (player_id, average, rating_count) VALUES
  ('00000000-0000-4000-8000-000000000001', 5.00, 1),
  ('00000000-0000-4000-8000-000000000002', 4.80, 5)
ON CONFLICT DO NOTHING;

INSERT INTO app.blocks (blocker_id, blocked_id) VALUES
  ('00000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000003')
ON CONFLICT DO NOTHING;

INSERT INTO app.reports (id, reporter_id, target_type, target_id, reason) VALUES
  ('31000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000004', 'profile',
    '00000000-0000-4000-8000-000000000003', 'Pilot moderation example')
ON CONFLICT DO NOTHING;

INSERT INTO app.consent_records (id, user_id, purpose, policy_version) VALUES
  ('31100000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'health_data', 'pilot-1'),
  ('31100000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'video_analysis', 'pilot-1')
ON CONFLICT DO NOTHING;

INSERT INTO app.connected_apps (user_id, provider, scopes) VALUES
  ('00000000-0000-4000-8000-000000000001', 'apple_health', ARRAY['workouts', 'heart_rate'])
ON CONFLICT DO NOTHING;

INSERT INTO app.session_logs (id, player_id, session_type, source, external_id, starts_at, ends_at, match_id) VALUES
  ('31200000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'match',
    'apple_health', 'pilot-workout-1', '2030-06-05 10:00-05', '2030-06-05 11:30-05',
    '30400000-0000-4000-8000-000000000001')
ON CONFLICT DO NOTHING;

INSERT INTO app.session_health_metrics (session_id, player_id, provider, avg_heart_rate,
  max_heart_rate, active_calories) VALUES
  ('31200000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'apple_health',
    132, 168, 640)
ON CONFLICT DO NOTHING;

INSERT INTO app.club_memberships (club_id, user_id) VALUES
  ('20000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('20000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003')
ON CONFLICT DO NOTHING;

INSERT INTO app.follows (follower_id, followee_id, club_id) VALUES
  ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', NULL),
  ('00000000-0000-4000-8000-000000000001', NULL, '20000000-0000-4000-8000-000000000001')
ON CONFLICT DO NOTHING;

INSERT INTO app.feed_posts (id, author_id, kind, body, visibility, club_id) VALUES
  ('31300000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'text',
    'Only me note', 'only_me', NULL),
  ('31300000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'session',
    'Followers update', 'followers', NULL),
  ('31300000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000001', 'text',
    'Club update', 'club', '20000000-0000-4000-8000-000000000001'),
  ('31300000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000001', 'match_result',
    'Public update', 'public', NULL)
ON CONFLICT DO NOTHING;

INSERT INTO app.kudos (post_id, user_id) VALUES
  ('31300000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000002')
ON CONFLICT DO NOTHING;

INSERT INTO app.feed_comments (id, post_id, author_id, body) VALUES
  ('31400000-0000-4000-8000-000000000001', '31300000-0000-4000-8000-000000000002',
    '00000000-0000-4000-8000-000000000002', 'Nice session.')
ON CONFLICT DO NOTHING;

INSERT INTO app.challenges (id, title, metric, target, cadence, city, state, starts_at, ends_at, is_published) VALUES
  ('31500000-0000-4000-8000-000000000001', 'June court hours', 'court_hours', 8, 'monthly',
    'Arlington Heights', 'IL', '2030-06-01 00:00-05', '2030-07-01 00:00-05', true)
ON CONFLICT DO NOTHING;

INSERT INTO app.challenge_participants (challenge_id, player_id, progress) VALUES
  ('31500000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 1.5)
ON CONFLICT DO NOTHING;

INSERT INTO app.leaderboard_settings (player_id, is_visible) VALUES
  ('00000000-0000-4000-8000-000000000002', true)
ON CONFLICT DO NOTHING;

INSERT INTO app.court_leaderboard_entries (club_id, time_window, period_start, player_id, rank, confirmed_wins) VALUES
  ('20000000-0000-4000-8000-000000000001', 'month', '2030-06-01', '00000000-0000-4000-8000-000000000002', 1, 1)
ON CONFLICT DO NOTHING;

INSERT INTO app.clips (id, user_id, storage_key, content_type, size_bytes, duration_ms, status) VALUES
  ('31600000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001',
    'pilot/clips/serve.mp4', 'video/mp4', 1048576, 8000, 'ready')
ON CONFLICT DO NOTHING;

INSERT INTO app.ai_coach_jobs (id, user_id, kind, clip_id, idempotency_key, status, deadline_at) VALUES
  ('31700000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'clip_analysis',
    '31600000-0000-4000-8000-000000000001', 'pilot-clip-job', 'succeeded', '2035-01-01 00:00-05')
ON CONFLICT DO NOTHING;

INSERT INTO app.clip_analyses (job_id, clip_id, user_id, playstyle, summary, hud) VALUES
  ('31700000-0000-4000-8000-000000000001', '31600000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000001', 'all_court', 'Fixture serve feedback.', '{"frames": []}')
ON CONFLICT DO NOTHING;

INSERT INTO app.drills (id, user_id, title, focus_area, instructions, duration_minutes) VALUES
  ('31800000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001',
    'Serve targets', 'serve', 'Hit ten serves to each target.', 20)
ON CONFLICT DO NOTHING;

INSERT INTO app.workout_logs (id, user_id, title, days_per_week, equipment) VALUES
  ('31900000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001',
    'Footwork week', 3, ARRAY['cones', 'jump rope'])
ON CONFLICT DO NOTHING;

COMMIT;
