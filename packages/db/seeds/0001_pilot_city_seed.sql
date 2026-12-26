BEGIN;

INSERT INTO app.users (id, name, email, is_minor) VALUES
  ('00000000-0000-4000-8000-000000000001', 'Taylor Brooks', 'taylor@example.test', false),
  ('00000000-0000-4000-8000-000000000002', 'Morgan Reed', 'morgan@example.test', false),
  ('00000000-0000-4000-8000-000000000003', 'Jordan Ellis', 'jordan@example.test', false),
  ('00000000-0000-4000-8000-000000000004', 'Riley Shaw', 'riley@example.test', false),
  ('00000000-0000-4000-8000-000000000005', 'Casey Foster', 'casey@example.test', true)
ON CONFLICT DO NOTHING;

INSERT INTO app.user_roles (user_id, role) VALUES
  ('00000000-0000-4000-8000-000000000001', 'player'),
  ('00000000-0000-4000-8000-000000000002', 'player'),
  ('00000000-0000-4000-8000-000000000003', 'coach'),
  ('00000000-0000-4000-8000-000000000004', 'coach'),
  ('00000000-0000-4000-8000-000000000005', 'coach')
ON CONFLICT DO NOTHING;

INSERT INTO app.player_profiles (
  user_id, display_name, self_reported_utr, self_reported_ntrp, courtside_rating,
  dominant_hand, backhand_style, preferred_surface, home_city, home_state, home_zip
) VALUES
  ('00000000-0000-4000-8000-000000000001', 'Taylor B.', 5.20, 3.5, 1400,
    'right', 'two_handed', 'hard', 'Arlington Heights', 'IL', '60005'),
  ('00000000-0000-4000-8000-000000000002', 'Morgan R.', 6.80, 4.0, 1500,
    'left', 'one_handed', 'indoor', 'Schaumburg', 'IL', '60193')
ON CONFLICT DO NOTHING;

INSERT INTO app.coach_profiles (
  user_id, display_name, bio, certifications, playing_background, hourly_rate_cents,
  home_city, home_state, home_zip, is_public
) VALUES
  ('00000000-0000-4000-8000-000000000003', 'Jordan E.', 'Adult lessons and junior clinics.',
    ARRAY['PTR'], 'Former college singles player', 8500, 'Palatine', 'IL', '60067', true),
  ('00000000-0000-4000-8000-000000000004', 'Riley S.', 'Beginner lessons and doubles clinics.',
    ARRAY['USPTA'], 'Local doubles league player', 7500, 'Schaumburg', 'IL', '60193', false)
ON CONFLICT DO NOTHING;

INSERT INTO app.accounts (user_id, type, provider, provider_account_id) VALUES
  ('00000000-0000-4000-8000-000000000001', 'oidc', 'seed-provider', 'seed-taylor'),
  ('00000000-0000-4000-8000-000000000002', 'oidc', 'seed-provider', 'seed-morgan'),
  ('00000000-0000-4000-8000-000000000003', 'oidc', 'seed-provider', 'seed-jordan'),
  ('00000000-0000-4000-8000-000000000004', 'oidc', 'seed-provider', 'seed-riley')
ON CONFLICT DO NOTHING;

INSERT INTO app.sessions (session_token, user_id, expires) VALUES
  ('fixture-session-taylor', '00000000-0000-4000-8000-000000000001', now() + interval '7 days'),
  ('fixture-session-morgan', '00000000-0000-4000-8000-000000000002', now() + interval '7 days'),
  ('fixture-session-jordan', '00000000-0000-4000-8000-000000000003', now() + interval '7 days'),
  ('fixture-session-riley', '00000000-0000-4000-8000-000000000004', now() + interval '7 days')
ON CONFLICT DO NOTHING;

INSERT INTO app.verification_tokens (identifier, token, expires)
VALUES ('taylor@example.test', 'fixture-verification-taylor', now() + interval '1 day')
ON CONFLICT DO NOTHING;

COMMIT;
