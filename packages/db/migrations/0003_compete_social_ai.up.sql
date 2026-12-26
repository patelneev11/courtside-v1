BEGIN;

-- Policy helpers live outside app: request roles can trigger them through RLS but cannot call them.
CREATE SCHEMA app_private;
REVOKE ALL ON SCHEMA app_private FROM PUBLIC;

-- Phase 3: Compete

CREATE TABLE app.leagues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  city text NOT NULL,
  state text NOT NULL,
  is_public boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, city, state)
);

CREATE TABLE app.seasons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES app.leagues(id) ON DELETE CASCADE,
  name text NOT NULL,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'enrolling', 'active', 'playoffs', 'completed', 'cancelled')),
  fee_cents integer NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  currency text NOT NULL DEFAULT 'usd' CHECK (currency ~ '^[a-z]{3}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on - starts_on BETWEEN 42 AND 56),
  UNIQUE (league_id, name)
);

CREATE TABLE app.divisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  season_id uuid NOT NULL REFERENCES app.seasons(id) ON DELETE CASCADE,
  name text NOT NULL,
  format text NOT NULL CHECK (format IN ('singles', 'doubles', 'mixed')),
  level_min numeric(2,1) NOT NULL CHECK (level_min BETWEEN 2.5 AND 5.5),
  level_max numeric(2,1) NOT NULL CHECK (level_max BETWEEN 2.5 AND 5.5),
  is_junior boolean NOT NULL DEFAULT false,
  capacity integer NOT NULL CHECK (capacity > 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (level_max >= level_min),
  UNIQUE (season_id, name)
);

CREATE TABLE app.enrollments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  division_id uuid NOT NULL REFERENCES app.divisions(id) ON DELETE CASCADE,
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  partner_id uuid REFERENCES app.users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'cancelled', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (partner_id <> player_id),
  UNIQUE (division_id, player_id)
);

CREATE TABLE app.weekly_pairings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  division_id uuid NOT NULL REFERENCES app.divisions(id) ON DELETE CASCADE,
  week_number smallint NOT NULL CHECK (week_number BETWEEN 1 AND 8),
  player_a_id uuid REFERENCES app.users(id) ON DELETE SET NULL,
  player_b_id uuid REFERENCES app.users(id) ON DELETE SET NULL,
  window_starts_at timestamptz NOT NULL,
  window_ends_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (player_a_id <> player_b_id),
  CHECK (window_ends_at > window_starts_at),
  UNIQUE (division_id, week_number, player_a_id),
  UNIQUE (division_id, week_number, player_b_id),
  UNIQUE (id, division_id)
);

CREATE TABLE app.matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL CHECK (source IN ('league', 'playoff', 'gauntlet', 'casual')),
  division_id uuid REFERENCES app.divisions(id) ON DELETE CASCADE,
  pairing_id uuid UNIQUE,
  player_a_id uuid REFERENCES app.users(id) ON DELETE SET NULL,
  player_b_id uuid REFERENCES app.users(id) ON DELETE SET NULL,
  partner_a_id uuid REFERENCES app.users(id) ON DELETE SET NULL,
  partner_b_id uuid REFERENCES app.users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'unscheduled' CHECK (status IN
    ('unscheduled', 'scheduled', 'awaiting_confirmation', 'disputed', 'confirmed', 'forfeited')),
  scheduled_starts_at timestamptz,
  scheduled_ends_at timestamptz,
  court_booking_id uuid REFERENCES app.court_bookings(id) ON DELETE SET NULL,
  winner_id uuid,
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (player_a_id <> player_b_id),
  CHECK ((source IN ('league', 'playoff')) = (division_id IS NOT NULL)),
  CHECK (pairing_id IS NULL OR division_id IS NOT NULL),
  CHECK (scheduled_ends_at > scheduled_starts_at),
  CHECK (winner_id IS NULL OR winner_id IN (player_a_id, player_b_id)),
  CHECK (status <> 'confirmed' OR (winner_id IS NOT NULL AND confirmed_at IS NOT NULL)),
  FOREIGN KEY (pairing_id, division_id) REFERENCES app.weekly_pairings(id, division_id) ON DELETE CASCADE
);

CREATE TABLE app.match_schedule_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id uuid NOT NULL REFERENCES app.matches(id) ON DELETE CASCADE,
  proposed_by uuid REFERENCES app.users(id) ON DELETE SET NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  booking_id uuid REFERENCES app.court_bookings(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'replaced')),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);

CREATE TABLE app.match_score_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id uuid NOT NULL REFERENCES app.matches(id) ON DELETE CASCADE,
  reported_by uuid REFERENCES app.users(id) ON DELETE SET NULL,
  sets jsonb NOT NULL CHECK (jsonb_typeof(sets) = 'array'),
  -- No foreign key, like matches.winner_id: expiry settlement needs the result after account deletion.
  winner_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'disputed', 'superseded')),
  confirm_by timestamptz NOT NULL DEFAULT now() + interval '48 hours',
  responded_by uuid REFERENCES app.users(id) ON DELETE SET NULL,
  responded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (responded_by <> reported_by),
  CHECK (responded_by IS NULL OR responded_at IS NOT NULL)
);

CREATE TABLE app.standings (
  division_id uuid NOT NULL REFERENCES app.divisions(id) ON DELETE CASCADE,
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  wins integer NOT NULL DEFAULT 0 CHECK (wins >= 0),
  losses integer NOT NULL DEFAULT 0 CHECK (losses >= 0),
  forfeits integer NOT NULL DEFAULT 0 CHECK (forfeits >= 0),
  points integer NOT NULL DEFAULT 0,
  sets_won integer NOT NULL DEFAULT 0 CHECK (sets_won >= 0),
  sets_lost integer NOT NULL DEFAULT 0 CHECK (sets_lost >= 0),
  games_won integer NOT NULL DEFAULT 0 CHECK (games_won >= 0),
  games_lost integer NOT NULL DEFAULT 0 CHECK (games_lost >= 0),
  rank integer CHECK (rank > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (division_id, player_id)
);

CREATE TABLE app.playoff_brackets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  division_id uuid NOT NULL UNIQUE REFERENCES app.divisions(id) ON DELETE CASCADE,
  size smallint NOT NULL CHECK (size IN (2, 4, 8, 16)),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'completed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.playoff_bracket_matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bracket_id uuid NOT NULL REFERENCES app.playoff_brackets(id) ON DELETE CASCADE,
  round smallint NOT NULL CHECK (round > 0),
  slot smallint NOT NULL CHECK (slot > 0),
  player_a_id uuid REFERENCES app.users(id) ON DELETE SET NULL,
  player_b_id uuid REFERENCES app.users(id) ON DELETE SET NULL,
  match_id uuid UNIQUE REFERENCES app.matches(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (player_a_id <> player_b_id),
  UNIQUE (bracket_id, round, slot)
);

CREATE TABLE app.gauntlet_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'matching'
    CHECK (status IN ('matching', 'in_progress', 'completed', 'cancelled')),
  current_match_id uuid REFERENCES app.matches(id) ON DELETE SET NULL,
  completed_matches integer NOT NULL DEFAULT 0 CHECK (completed_matches >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, player_id)
);

CREATE TABLE app.gauntlet_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('casual', 'rated', 'hitting', 'sub')),
  city text NOT NULL,
  state text NOT NULL,
  level_min numeric(2,1) NOT NULL CHECK (level_min BETWEEN 1.0 AND 7.0),
  level_max numeric(2,1) NOT NULL CHECK (level_max BETWEEN 1.0 AND 7.0),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  note text CHECK (length(note) <= 500),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'filled', 'cancelled', 'expired')),
  is_hidden boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (level_max >= level_min),
  CHECK (ends_at > starts_at)
);

CREATE TABLE app.gauntlet_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES app.gauntlet_posts(id) ON DELETE CASCADE,
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  run_id uuid,
  status text NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'accepted', 'declined', 'withdrawn')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (run_id, player_id) REFERENCES app.gauntlet_runs(id, player_id),
  UNIQUE (post_id, player_id)
);

-- Coordinates are rounded to two decimals (about 1 km); exact player locations are never stored.
CREATE TABLE app.partner_preferences (
  player_id uuid PRIMARY KEY REFERENCES app.player_profiles(user_id) ON DELETE CASCADE,
  city text NOT NULL,
  state text NOT NULL,
  latitude numeric(4,2) CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(5,2) CHECK (longitude BETWEEN -180 AND 180),
  max_distance_miles smallint NOT NULL DEFAULT 15 CHECK (max_distance_miles BETWEEN 1 AND 100),
  formats text[] NOT NULL DEFAULT '{singles}' CHECK (formats <@ ARRAY['singles', 'doubles', 'mixed']),
  availability jsonb NOT NULL DEFAULT '[]',
  courtside_rating numeric(7,2) NOT NULL DEFAULT 1500,
  is_active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((latitude IS NULL) = (longitude IS NULL))
);

CREATE TABLE app.partner_suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  candidate_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  score numeric(6,3) NOT NULL,
  reasons jsonb NOT NULL DEFAULT '{}',
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (player_id <> candidate_id),
  UNIQUE (player_id, candidate_id)
);

CREATE TABLE app.partner_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
  message text CHECK (length(message) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (requester_id <> recipient_id)
);

CREATE TABLE app.rating_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  match_id uuid NOT NULL REFERENCES app.matches(id) ON DELETE CASCADE,
  algorithm_version text NOT NULL,
  rating_before numeric(7,2) NOT NULL,
  rating_after numeric(7,2) NOT NULL,
  rated_matches integer NOT NULL CHECK (rated_matches > 0),
  confidence text NOT NULL CHECK (confidence IN ('provisional', 'established')),
  applied_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (player_id, match_id, algorithm_version)
);

CREATE TABLE app.honor_ratings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id uuid NOT NULL REFERENCES app.matches(id) ON DELETE CASCADE,
  rater_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  ratee_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  score smallint NOT NULL CHECK (score BETWEEN 1 AND 5),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (rater_id <> ratee_id),
  UNIQUE (match_id, rater_id, ratee_id)
);

CREATE TABLE app.honor_scores (
  player_id uuid PRIMARY KEY REFERENCES app.users(id) ON DELETE CASCADE,
  average numeric(3,2) NOT NULL CHECK (average BETWEEN 1 AND 5),
  rating_count integer NOT NULL CHECK (rating_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.blocks (
  blocker_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  blocked_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (blocker_id <> blocked_id),
  PRIMARY KEY (blocker_id, blocked_id)
);

CREATE TABLE app.reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  target_type text NOT NULL
    CHECK (target_type IN ('profile', 'feed_post', 'feed_comment', 'gauntlet_post', 'match')),
  target_id uuid NOT NULL,
  reason text NOT NULL,
  details text CHECK (length(details) <= 2000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved', 'dismissed')),
  resolution_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Phase 4: Activity and Social

CREATE TABLE app.session_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  session_type text NOT NULL CHECK (session_type IN ('match', 'practice', 'drill', 'lesson', 'fitness')),
  source text NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual', 'phone', 'watch', 'apple_health', 'health_connect')),
  external_id text,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  match_id uuid REFERENCES app.matches(id) ON DELETE SET NULL,
  booking_id uuid REFERENCES app.court_bookings(id) ON DELETE SET NULL,
  lesson_id uuid REFERENCES app.coach_lessons(id) ON DELETE SET NULL,
  is_flagged boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  UNIQUE (player_id, source, external_id),
  UNIQUE (id, player_id)
);

CREATE TABLE app.session_health_metrics (
  session_id uuid PRIMARY KEY,
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('apple_health', 'health_connect')),
  avg_heart_rate smallint CHECK (avg_heart_rate BETWEEN 20 AND 260),
  max_heart_rate smallint CHECK (max_heart_rate BETWEEN 20 AND 260),
  active_calories integer CHECK (active_calories >= 0),
  distance_meters integer CHECK (distance_meters >= 0),
  steps integer CHECK (steps >= 0),
  heart_rate_zones jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (session_id, player_id) REFERENCES app.session_logs(id, player_id) ON DELETE CASCADE
);

-- Managed by the server: membership is what makes a post's "club" audience enforceable.
CREATE TABLE app.club_memberships (
  club_id uuid NOT NULL REFERENCES app.clubs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, club_id)
);

CREATE TABLE app.follows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  follower_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  followee_id uuid REFERENCES app.users(id) ON DELETE CASCADE,
  club_id uuid REFERENCES app.clubs(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(followee_id, club_id) = 1),
  CHECK (follower_id <> followee_id),
  UNIQUE (follower_id, followee_id),
  UNIQUE (follower_id, club_id)
);

CREATE TABLE app.feed_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'text'
    CHECK (kind IN ('text', 'session', 'match_result', 'personal_best', 'badge')),
  body text CHECK (length(body) <= 2000),
  visibility text NOT NULL DEFAULT 'only_me'
    CHECK (visibility IN ('only_me', 'followers', 'club', 'public')),
  club_id uuid REFERENCES app.clubs(id),
  session_log_id uuid REFERENCES app.session_logs(id) ON DELETE SET NULL,
  match_id uuid REFERENCES app.matches(id) ON DELETE SET NULL,
  is_hidden boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (visibility <> 'club' OR club_id IS NOT NULL)
);

CREATE TABLE app.kudos (
  post_id uuid NOT NULL REFERENCES app.feed_posts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE app.feed_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES app.feed_posts(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  is_hidden boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  metric text NOT NULL CHECK (metric IN ('court_hours', 'sessions', 'skill_score')),
  target numeric(10,2) NOT NULL CHECK (target > 0),
  cadence text NOT NULL CHECK (cadence IN ('weekly', 'monthly')),
  club_id uuid REFERENCES app.clubs(id),
  city text,
  state text,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  is_published boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK ((city IS NULL) = (state IS NULL))
);

CREATE TABLE app.challenge_participants (
  challenge_id uuid NOT NULL REFERENCES app.challenges(id) ON DELETE CASCADE,
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  progress numeric(10,2) NOT NULL DEFAULT 0 CHECK (progress >= 0),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (challenge_id, player_id)
);

CREATE TABLE app.leaderboard_settings (
  player_id uuid PRIMARY KEY REFERENCES app.users(id) ON DELETE CASCADE,
  is_visible boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.court_leaderboard_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL REFERENCES app.clubs(id) ON DELETE CASCADE,
  court_id uuid,
  time_window text NOT NULL CHECK (time_window IN ('week', 'month', 'all_time')),
  period_start date NOT NULL,
  level numeric(2,1) CHECK (level BETWEEN 1.0 AND 7.0),
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  rank integer NOT NULL CHECK (rank > 0),
  confirmed_wins integer NOT NULL DEFAULT 0 CHECK (confirmed_wins >= 0),
  checked_sessions integer NOT NULL DEFAULT 0 CHECK (checked_sessions >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (club_id, court_id) REFERENCES app.courts(club_id, id) ON DELETE CASCADE
);

-- Phase 5: AI Coach, consent and connected apps

CREATE TABLE app.consent_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('health_data', 'video_analysis', 'calendar', 'sms')),
  policy_version text NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CHECK (revoked_at >= granted_at)
);

-- No provider tokens: credentials belong in the secret store, not in request-readable rows.
CREATE TABLE app.connected_apps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  provider text NOT NULL
    CHECK (provider IN ('apple_health', 'health_connect', 'google_calendar', 'apple_calendar')),
  scopes text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, provider)
);

CREATE TABLE app.clips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  storage_key text UNIQUE,
  -- The video_analysis grant the upload was authorised under; a later grant does not revive it.
  consent_id uuid REFERENCES app.consent_records(id) ON DELETE SET NULL,
  content_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  duration_ms integer CHECK (duration_ms > 0),
  status text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'ready', 'deleted')),
  expires_at timestamptz,
  deleted_at timestamptz,
  purged_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (storage_key IS NOT NULL OR purged_at IS NOT NULL),
  UNIQUE (id, user_id)
);

CREATE TABLE app.ai_coach_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('clip_analysis', 'chat', 'playstyle', 'drills', 'workout')),
  clip_id uuid,
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'expired')),
  admitted_at timestamptz NOT NULL DEFAULT now(),
  deadline_at timestamptz NOT NULL,
  published_at timestamptz,
  lease_owner text,
  lease_expires_at timestamptz,
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  finished_at timestamptz,
  failure_code text,
  reserved_cost_microusd bigint NOT NULL DEFAULT 0 CHECK (reserved_cost_microusd >= 0),
  actual_cost_microusd bigint CHECK (actual_cost_microusd >= 0),
  deleted_at timestamptz,
  purged_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (deadline_at > admitted_at),
  -- Deleting a clip row keeps the job's cost and quota accounting.
  FOREIGN KEY (clip_id, user_id) REFERENCES app.clips(id, user_id) ON DELETE SET NULL (clip_id),
  UNIQUE (id, clip_id, user_id),
  UNIQUE (user_id, idempotency_key),
  UNIQUE (id, user_id)
);

CREATE TABLE app.clip_analyses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL UNIQUE,
  clip_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  playstyle text CHECK (playstyle IN ('aggressive_baseliner', 'defensive_baseliner', 'counterpuncher',
    'all_court', 'serve_and_volley', 'big_server')),
  summary text NOT NULL,
  recommendations jsonb NOT NULL DEFAULT '[]',
  hud jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (job_id, clip_id, user_id) REFERENCES app.ai_coach_jobs(id, clip_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (clip_id, user_id) REFERENCES app.clips(id, user_id) ON DELETE CASCADE
);

CREATE TABLE app.drills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  job_id uuid,
  title text NOT NULL,
  focus_area text,
  instructions text NOT NULL,
  duration_minutes smallint CHECK (duration_minutes > 0),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (job_id, user_id) REFERENCES app.ai_coach_jobs(id, user_id) ON DELETE CASCADE
);

CREATE TABLE app.workout_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  job_id uuid,
  title text NOT NULL,
  days_per_week smallint CHECK (days_per_week IN (3, 5, 7)),
  equipment text[] NOT NULL DEFAULT '{}',
  plan jsonb NOT NULL DEFAULT '{}',
  notes text,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (job_id, user_id) REFERENCES app.ai_coach_jobs(id, user_id) ON DELETE CASCADE
);

-- Indexes

CREATE INDEX leagues_city_idx ON app.leagues (state, city) WHERE is_public;
CREATE INDEX seasons_league_dates_idx ON app.seasons (league_id, starts_on);
CREATE INDEX enrollments_player_idx ON app.enrollments (player_id, division_id);
CREATE INDEX enrollments_partner_idx ON app.enrollments (partner_id) WHERE partner_id IS NOT NULL;
CREATE INDEX weekly_pairings_player_a_idx ON app.weekly_pairings (player_a_id, window_starts_at);
CREATE INDEX weekly_pairings_player_b_idx ON app.weekly_pairings (player_b_id, window_starts_at);
CREATE INDEX matches_player_a_idx ON app.matches (player_a_id, status);
CREATE INDEX matches_player_b_idx ON app.matches (player_b_id, status);
CREATE INDEX matches_partner_a_idx ON app.matches (partner_a_id) WHERE partner_a_id IS NOT NULL;
CREATE INDEX matches_partner_b_idx ON app.matches (partner_b_id) WHERE partner_b_id IS NOT NULL;
CREATE INDEX matches_division_idx ON app.matches (division_id, status);
CREATE INDEX match_score_confirmations_match_idx ON app.match_score_confirmations (match_id);
CREATE UNIQUE INDEX match_score_confirmations_reporter_idx ON app.match_score_confirmations (match_id, reported_by);
CREATE UNIQUE INDEX match_score_confirmations_confirmed_idx ON app.match_score_confirmations (match_id)
  WHERE status = 'confirmed';
CREATE UNIQUE INDEX match_schedule_proposals_pending_idx ON app.match_schedule_proposals (match_id)
  WHERE status = 'pending';
CREATE INDEX match_schedule_proposals_match_idx ON app.match_schedule_proposals (match_id, created_at);
CREATE INDEX match_score_confirmations_due_idx ON app.match_score_confirmations (confirm_by)
  WHERE status = 'pending';
CREATE INDEX standings_division_rank_idx ON app.standings
  (division_id, points DESC, wins DESC, sets_won DESC, games_won DESC);
CREATE INDEX standings_player_idx ON app.standings (player_id);
CREATE INDEX gauntlet_runs_player_idx ON app.gauntlet_runs (player_id, created_at DESC);
CREATE INDEX gauntlet_posts_city_level_idx ON app.gauntlet_posts
  (state, city, level_min, level_max, starts_at) WHERE status = 'open' AND NOT is_hidden;
CREATE INDEX gauntlet_posts_author_idx ON app.gauntlet_posts (author_id);
CREATE INDEX gauntlet_entries_player_idx ON app.gauntlet_entries (player_id);
CREATE INDEX partner_preferences_city_rating_idx ON app.partner_preferences
  (state, city, courtside_rating) WHERE is_active;
CREATE INDEX partner_preferences_location_rating_idx ON app.partner_preferences
  (latitude, longitude, courtside_rating) WHERE is_active;
CREATE INDEX partner_suggestions_rank_idx ON app.partner_suggestions (player_id, score DESC);
CREATE UNIQUE INDEX partner_requests_pending_idx ON app.partner_requests
  (LEAST(requester_id, recipient_id), GREATEST(requester_id, recipient_id)) WHERE status = 'pending';
CREATE INDEX partner_requests_requester_idx ON app.partner_requests (requester_id, status);
CREATE INDEX partner_requests_recipient_idx ON app.partner_requests (recipient_id, status);
CREATE INDEX rating_history_player_time_idx ON app.rating_history (player_id, applied_at DESC);
CREATE INDEX honor_ratings_ratee_idx ON app.honor_ratings (ratee_id);
CREATE INDEX blocks_blocked_idx ON app.blocks (blocked_id, blocker_id);
CREATE INDEX reports_queue_idx ON app.reports (status, created_at);
CREATE INDEX reports_reporter_idx ON app.reports (reporter_id);
CREATE INDEX session_logs_player_time_idx ON app.session_logs (player_id, starts_at DESC);
CREATE INDEX session_health_metrics_player_idx ON app.session_health_metrics (player_id);
CREATE INDEX club_memberships_club_idx ON app.club_memberships (club_id);
CREATE INDEX follows_followee_idx ON app.follows (followee_id, follower_id);
CREATE INDEX follows_club_idx ON app.follows (club_id) WHERE club_id IS NOT NULL;
CREATE INDEX feed_posts_author_time_idx ON app.feed_posts (author_id, created_at DESC);
CREATE INDEX feed_posts_club_time_idx ON app.feed_posts (club_id, created_at DESC) WHERE visibility = 'club';
CREATE INDEX feed_posts_public_time_idx ON app.feed_posts (created_at DESC) WHERE visibility = 'public';
CREATE INDEX kudos_user_idx ON app.kudos (user_id);
CREATE INDEX feed_comments_post_time_idx ON app.feed_comments (post_id, created_at);
CREATE INDEX challenges_city_time_idx ON app.challenges (state, city, ends_at) WHERE is_published;
CREATE INDEX challenges_club_time_idx ON app.challenges (club_id, ends_at) WHERE is_published;
CREATE INDEX challenge_participants_player_idx ON app.challenge_participants (player_id);
CREATE INDEX court_leaderboard_rank_idx ON app.court_leaderboard_entries
  (club_id, court_id, time_window, period_start, level, rank);
CREATE UNIQUE INDEX court_leaderboard_entry_idx ON app.court_leaderboard_entries
  (club_id, COALESCE(court_id, '00000000-0000-0000-0000-000000000000'), time_window, period_start,
    COALESCE(level, 0), player_id);
CREATE INDEX court_leaderboard_player_idx ON app.court_leaderboard_entries (player_id);
CREATE UNIQUE INDEX consent_records_active_idx ON app.consent_records (user_id, purpose)
  WHERE revoked_at IS NULL;
CREATE INDEX clips_user_time_idx ON app.clips (user_id, created_at DESC);
CREATE INDEX clips_expiry_idx ON app.clips (expires_at) WHERE status <> 'deleted';
CREATE INDEX clips_purge_idx ON app.clips (deleted_at) WHERE deleted_at IS NOT NULL AND purged_at IS NULL;
CREATE INDEX ai_coach_jobs_purge_idx ON app.ai_coach_jobs (deleted_at)
  WHERE deleted_at IS NOT NULL AND purged_at IS NULL;
CREATE UNIQUE INDEX ai_coach_jobs_clip_once_idx ON app.ai_coach_jobs (clip_id) WHERE kind = 'clip_analysis';
CREATE INDEX ai_coach_jobs_user_time_idx ON app.ai_coach_jobs (user_id, admitted_at DESC);
CREATE INDEX ai_coach_jobs_outbox_idx ON app.ai_coach_jobs (admitted_at) WHERE published_at IS NULL;
CREATE INDEX ai_coach_jobs_open_idx ON app.ai_coach_jobs (status, deadline_at)
  WHERE status IN ('queued', 'running');
CREATE INDEX clip_analyses_user_time_idx ON app.clip_analyses (user_id, created_at DESC);
CREATE INDEX drills_user_time_idx ON app.drills (user_id, created_at DESC);
CREATE INDEX workout_logs_user_time_idx ON app.workout_logs (user_id, created_at DESC);

-- Helpers

-- False for minors, unscreened and unknown users.
CREATE FUNCTION app_private.is_adult(subject uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT app.is_screened_adult(subject);
$$;

CREATE FUNCTION app_private.is_blocked(other uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM app.blocks
    WHERE (blocker_id = app.current_user_id() AND blocked_id = other)
      OR (blocker_id = other AND blocked_id = app.current_user_id())
  );
$$;

CREATE FUNCTION app_private.is_on_leaderboards(subject uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT FROM app.leaderboard_settings WHERE player_id = subject AND is_visible);
$$;

CREATE FUNCTION app_private.has_consent(subject uuid, wanted text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM app.consent_records WHERE user_id = subject AND purpose = wanted AND revoked_at IS NULL
  ) AND app_private.is_adult(subject);
$$;

-- Ready, unexpired, and the grant it was uploaded under is still in force.
CREATE FUNCTION app_private.is_clip_usable(wanted uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM app.clips c JOIN app.consent_records r ON r.id = c.consent_id
    WHERE c.id = wanted AND c.status = 'ready' AND (c.expires_at IS NULL OR c.expires_at > now())
      AND r.user_id = c.user_id AND r.purpose = 'video_analysis' AND r.revoked_at IS NULL
      AND app_private.is_adult(c.user_id)
  );
$$;

-- Ignores blocks, so a player can keep editing a log already linked to their match.
CREATE FUNCTION app_private.is_match_participant(wanted uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM app.matches m WHERE m.id = wanted
      AND app.current_user_id() IN (m.player_a_id, m.player_b_id, m.partner_a_id, m.partner_b_id)
  );
$$;

-- The responder cannot read the proposer's booking under RLS.
CREATE FUNCTION app_private.is_proposal_booking_live(wanted uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM app.match_schedule_proposals p WHERE p.id = wanted
      AND (p.booking_id IS NULL OR EXISTS (
        SELECT FROM app.court_bookings b WHERE b.id = p.booking_id AND b.player_id = p.proposed_by
          AND b.status = 'confirmed' AND b.starts_at <= p.starts_at AND b.ends_at >= p.ends_at
      ))
  );
$$;

CREATE FUNCTION app_private.is_job_feedback_visible(wanted uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT NOT EXISTS (
    SELECT FROM app.ai_coach_jobs j WHERE j.id = wanted
      AND (j.deleted_at IS NOT NULL
        OR (j.kind = 'clip_analysis' AND NOT app_private.is_clip_usable(j.clip_id)))
  );
$$;

CREATE FUNCTION app_private.enforce_adult_consent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'A revocation is final' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.revoked_at IS NULL AND NOT app_private.is_adult(NEW.user_id) THEN
    RAISE EXCEPTION 'Consent requires a screened adult' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION app_private.keep_division_age_group() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.is_junior IS DISTINCT FROM OLD.is_junior THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.id::text, 0));
    IF EXISTS (SELECT FROM app.enrollments WHERE division_id = NEW.id)
      OR EXISTS (SELECT FROM app.weekly_pairings WHERE division_id = NEW.id)
      OR EXISTS (SELECT FROM app.matches WHERE division_id = NEW.id) THEN
      RAISE EXCEPTION 'A division with players cannot change age group' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION app_private.stamp_clip_consent() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  NEW.consent_id := (
    SELECT id FROM app.consent_records
    WHERE user_id = NEW.user_id AND purpose = 'video_analysis' AND revoked_at IS NULL
  );
  RETURN NEW;
END;
$$;

CREATE FUNCTION app_private.stamp_clip_deletion() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF OLD.status = 'deleted' AND NEW.status <> 'deleted' THEN
    RAISE EXCEPTION 'A deleted clip cannot be restored' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'deleted' AND NEW.deleted_at IS NULL THEN
    NEW.deleted_at := now();
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION app_private.stamp_job_deletion() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  NEW.deleted_at := now();
  RETURN NEW;
END;
$$;

CREATE FUNCTION app_private.replace_schedule_proposal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE app.match_schedule_proposals SET status = 'replaced', resolved_at = now()
    WHERE match_id = NEW.match_id AND status = 'pending';
  RETURN NEW;
END;
$$;

CREATE FUNCTION app_private.stamp_proposal_resolution() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.status = 'accepted' THEN
    UPDATE app.matches SET status = 'scheduled', scheduled_starts_at = NEW.starts_at,
      scheduled_ends_at = NEW.ends_at, court_booking_id = NEW.booking_id
    WHERE id = NEW.match_id AND status IN ('unscheduled', 'scheduled');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Match cannot be scheduled in its current state' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  NEW.resolved_at := now();
  RETURN NEW;
END;
$$;

CREATE FUNCTION app.delete_clip(wanted uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE app.clips SET status = 'deleted'
    WHERE id = wanted AND user_id = app.current_user_id() AND status <> 'deleted';
  RETURN FOUND;
END;
$$;

CREATE FUNCTION app.delete_ai_coach_job(wanted uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE app.ai_coach_jobs SET deleted_at = now()
    WHERE id = wanted AND user_id = app.current_user_id() AND deleted_at IS NULL;
  RETURN FOUND;
END;
$$;

-- Removes a deleted job's derived personal data; the job row stays for cost and quota accounting.
CREATE FUNCTION app.purge_ai_coach_job(wanted uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM FROM app.ai_coach_jobs WHERE id = wanted AND deleted_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only deleted jobs can be purged' USING ERRCODE = 'check_violation';
  END IF;
  DELETE FROM app.clip_analyses WHERE job_id = wanted;
  DELETE FROM app.drills WHERE job_id = wanted;
  DELETE FROM app.workout_logs WHERE job_id = wanted;
  UPDATE app.ai_coach_jobs SET
    status = CASE WHEN status IN ('queued', 'running') THEN 'failed' ELSE status END,
    purged_at = now()
    WHERE id = wanted;
END;
$$;

-- Waits out a concurrent purge: the FK check alone lets a late result land on a deleted job.
CREATE FUNCTION app_private.reject_deleted_job_result() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  job record;
BEGIN
  SELECT deleted_at, purged_at INTO job FROM app.ai_coach_jobs WHERE id = NEW.job_id FOR SHARE;
  IF job.deleted_at IS NOT NULL OR job.purged_at IS NOT NULL THEN
    RAISE EXCEPTION 'The job was deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

-- Call after removing the stored object. Only deleted or expired clips can be purged.
CREATE FUNCTION app.purge_clip(wanted uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM FROM app.clips WHERE id = wanted AND (status = 'deleted' OR expires_at <= now()) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only deleted or expired clips can be purged' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE app.ai_coach_jobs SET deleted_at = now() WHERE clip_id = wanted AND deleted_at IS NULL;
  PERFORM app.purge_ai_coach_job(id) FROM app.ai_coach_jobs WHERE clip_id = wanted;
  DELETE FROM app.clip_analyses WHERE clip_id = wanted;
  UPDATE app.clips SET status = 'deleted', storage_key = NULL, purged_at = now() WHERE id = wanted;
END;
$$;

-- Applies to every writer, including courtside_service: junior divisions hold only screened minors,
-- and every other pairing, match or matching record holds only screened adults.
CREATE FUNCTION app_private.enforce_age_separation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  record_data jsonb := to_jsonb(NEW);
  old_data jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) END;
  junior boolean := false;
  column_name text;
  subject uuid;
BEGIN
  IF record_data ->> 'division_id' IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock_shared(hashtextextended(record_data ->> 'division_id', 0));
    SELECT is_junior INTO STRICT junior FROM app.divisions WHERE id = (record_data ->> 'division_id')::uuid;
  END IF;
  FOREACH column_name IN ARRAY TG_ARGV LOOP
    -- Unchanged players are not re-checked, so deleting one account never fails on another's age.
    CONTINUE WHEN old_data ->> column_name = record_data ->> column_name
      AND old_data ->> 'division_id' IS NOT DISTINCT FROM record_data ->> 'division_id';
    subject := (record_data ->> column_name)::uuid;
    IF subject IS NOT NULL AND NOT EXISTS (
      SELECT FROM app.users WHERE id = subject AND age_screened_at IS NOT NULL AND is_minor = junior
    ) THEN
      RAISE EXCEPTION 'Age group not allowed in %', TG_TABLE_NAME USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

-- These columns are nullable only so that account deletion can clear them.
CREATE FUNCTION app_private.require_on_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  column_name text;
BEGIN
  FOREACH column_name IN ARRAY TG_ARGV LOOP
    IF to_jsonb(NEW) ->> column_name IS NULL THEN
      RAISE EXCEPTION '% is required in %', column_name, TG_TABLE_NAME USING ERRCODE = 'not_null_violation';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

-- The lock serialises writers of one division week so two cannot book the same player at once.
CREATE FUNCTION app_private.one_pairing_per_week() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.division_id::text || ':' || NEW.week_number, 0));
  IF EXISTS (
    SELECT FROM app.weekly_pairings p
    WHERE p.division_id = NEW.division_id AND p.week_number = NEW.week_number AND p.id <> NEW.id
      AND (NEW.player_a_id IN (p.player_a_id, p.player_b_id)
        OR NEW.player_b_id IN (p.player_a_id, p.player_b_id))
  ) THEN
    RAISE EXCEPTION 'Player already paired this week' USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION app_private.keep_minor_posts_private() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT app_private.is_adult(NEW.author_id) THEN
    NEW.visibility := 'only_me';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION app_private.copy_partner_rating() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  SELECT courtside_rating INTO NEW.courtside_rating FROM app.player_profiles WHERE user_id = NEW.player_id;
  RETURN NEW;
END;
$$;

CREATE FUNCTION app_private.sync_partner_rating() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  UPDATE app.partner_preferences SET courtside_rating = NEW.courtside_rating WHERE player_id = NEW.user_id;
  RETURN NEW;
END;
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM PUBLIC;
REVOKE ALL ON FUNCTION app.delete_clip(uuid), app.delete_ai_coach_job(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.delete_clip(uuid), app.delete_ai_coach_job(uuid) TO courtside_app;
REVOKE ALL ON FUNCTION app.purge_ai_coach_job(uuid), app.purge_clip(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.purge_ai_coach_job(uuid), app.purge_clip(uuid) TO courtside_service;
GRANT EXECUTE ON FUNCTION app_private.is_match_participant(uuid) TO courtside_app;
GRANT EXECUTE ON FUNCTION app_private.is_proposal_booking_live(uuid) TO courtside_app;
GRANT EXECUTE ON FUNCTION app_private.is_adult(uuid), app_private.is_clip_usable(uuid),
  app_private.is_job_feedback_visible(uuid) TO courtside_app, courtside_service;
GRANT EXECUTE ON FUNCTION app_private.is_adult(uuid), app_private.is_blocked(uuid),
  app_private.has_consent(uuid, text), app_private.is_on_leaderboards(uuid) TO courtside_app;
GRANT EXECUTE ON FUNCTION app_private.has_consent(uuid, text), app_private.is_on_leaderboards(uuid)
  TO courtside_service;

CREATE TRIGGER enrollments_age BEFORE INSERT OR UPDATE OF division_id, player_id, partner_id
  ON app.enrollments FOR EACH ROW
  EXECUTE FUNCTION app_private.enforce_age_separation('player_id', 'partner_id');
CREATE TRIGGER weekly_pairings_age BEFORE INSERT OR UPDATE OF division_id, player_a_id, player_b_id
  ON app.weekly_pairings FOR EACH ROW
  EXECUTE FUNCTION app_private.enforce_age_separation('player_a_id', 'player_b_id');
CREATE TRIGGER weekly_pairings_one_per_week
  BEFORE INSERT OR UPDATE OF division_id, week_number, player_a_id, player_b_id
  ON app.weekly_pairings FOR EACH ROW EXECUTE FUNCTION app_private.one_pairing_per_week();
CREATE TRIGGER matches_age
  BEFORE INSERT OR UPDATE OF division_id, player_a_id, player_b_id, partner_a_id, partner_b_id
  ON app.matches FOR EACH ROW
  EXECUTE FUNCTION app_private.enforce_age_separation('player_a_id', 'player_b_id', 'partner_a_id', 'partner_b_id');
CREATE TRIGGER weekly_pairings_players AFTER INSERT ON app.weekly_pairings
  FOR EACH ROW EXECUTE FUNCTION app_private.require_on_insert('player_a_id', 'player_b_id');
CREATE TRIGGER matches_players AFTER INSERT ON app.matches
  FOR EACH ROW EXECUTE FUNCTION app_private.require_on_insert('player_a_id', 'player_b_id');
CREATE TRIGGER match_score_confirmations_players AFTER INSERT ON app.match_score_confirmations
  FOR EACH ROW EXECUTE FUNCTION app_private.require_on_insert('reported_by');
CREATE TRIGGER gauntlet_posts_age BEFORE INSERT OR UPDATE OF author_id ON app.gauntlet_posts
  FOR EACH ROW EXECUTE FUNCTION app_private.enforce_age_separation('author_id');
CREATE TRIGGER gauntlet_entries_age BEFORE INSERT OR UPDATE OF player_id ON app.gauntlet_entries
  FOR EACH ROW EXECUTE FUNCTION app_private.enforce_age_separation('player_id');
CREATE TRIGGER partner_preferences_age BEFORE INSERT OR UPDATE OF player_id ON app.partner_preferences
  FOR EACH ROW EXECUTE FUNCTION app_private.enforce_age_separation('player_id');
CREATE TRIGGER partner_suggestions_age BEFORE INSERT OR UPDATE OF player_id, candidate_id
  ON app.partner_suggestions FOR EACH ROW
  EXECUTE FUNCTION app_private.enforce_age_separation('player_id', 'candidate_id');
CREATE TRIGGER partner_requests_age BEFORE INSERT OR UPDATE OF requester_id, recipient_id
  ON app.partner_requests FOR EACH ROW
  EXECUTE FUNCTION app_private.enforce_age_separation('requester_id', 'recipient_id');
CREATE TRIGGER feed_posts_minor_privacy BEFORE INSERT OR UPDATE ON app.feed_posts
  FOR EACH ROW EXECUTE FUNCTION app_private.keep_minor_posts_private();
CREATE TRIGGER partner_preferences_rating BEFORE INSERT OR UPDATE ON app.partner_preferences
  FOR EACH ROW EXECUTE FUNCTION app_private.copy_partner_rating();
CREATE TRIGGER player_profiles_partner_rating AFTER UPDATE OF courtside_rating ON app.player_profiles
  FOR EACH ROW EXECUTE FUNCTION app_private.sync_partner_rating();

CREATE TRIGGER consent_records_adult BEFORE INSERT OR UPDATE ON app.consent_records
  FOR EACH ROW EXECUTE FUNCTION app_private.enforce_adult_consent();
CREATE TRIGGER divisions_age_group BEFORE UPDATE OF is_junior ON app.divisions
  FOR EACH ROW EXECUTE FUNCTION app_private.keep_division_age_group();
CREATE TRIGGER clips_consent BEFORE INSERT ON app.clips
  FOR EACH ROW EXECUTE FUNCTION app_private.stamp_clip_consent();
CREATE TRIGGER clips_deletion BEFORE UPDATE OF status ON app.clips
  FOR EACH ROW EXECUTE FUNCTION app_private.stamp_clip_deletion();
CREATE TRIGGER ai_coach_jobs_clip AFTER INSERT ON app.ai_coach_jobs
  FOR EACH ROW WHEN (NEW.kind = 'clip_analysis') EXECUTE FUNCTION app_private.require_on_insert('clip_id');
CREATE TRIGGER clip_analyses_live_job BEFORE INSERT ON app.clip_analyses
  FOR EACH ROW EXECUTE FUNCTION app_private.reject_deleted_job_result();
CREATE TRIGGER drills_live_job BEFORE INSERT ON app.drills
  FOR EACH ROW EXECUTE FUNCTION app_private.reject_deleted_job_result();
CREATE TRIGGER workout_logs_live_job BEFORE INSERT ON app.workout_logs
  FOR EACH ROW EXECUTE FUNCTION app_private.reject_deleted_job_result();
CREATE TRIGGER ai_coach_jobs_deletion BEFORE UPDATE OF deleted_at ON app.ai_coach_jobs
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL) EXECUTE FUNCTION app_private.stamp_job_deletion();
CREATE TRIGGER match_schedule_proposals_replace BEFORE INSERT ON app.match_schedule_proposals
  FOR EACH ROW EXECUTE FUNCTION app_private.replace_schedule_proposal();
CREATE TRIGGER match_schedule_proposals_resolve BEFORE UPDATE OF status ON app.match_schedule_proposals
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION app_private.stamp_proposal_resolution();

-- Owner-only policies for the SECURITY DEFINER functions above (RLS is forced).
CREATE POLICY enrollments_owner ON app.enrollments FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY weekly_pairings_owner ON app.weekly_pairings FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY matches_owner ON app.matches FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY matches_schedule_owner ON app.matches FOR UPDATE TO CURRENT_USER
  USING (true) WITH CHECK (true);
CREATE POLICY match_schedule_proposals_owner ON app.match_schedule_proposals FOR ALL TO CURRENT_USER
  USING (true) WITH CHECK (true);
CREATE POLICY clips_owner ON app.clips FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY ai_coach_jobs_owner ON app.ai_coach_jobs FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY clip_analyses_owner ON app.clip_analyses FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY drills_owner ON app.drills FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY workout_logs_owner ON app.workout_logs FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

-- Owner-only read policies for the SECURITY DEFINER helpers above (RLS is forced).
CREATE POLICY divisions_read_owner ON app.divisions FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY blocks_read_owner ON app.blocks FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY leaderboard_settings_read_owner ON app.leaderboard_settings FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY consent_records_read_owner ON app.consent_records FOR SELECT TO CURRENT_USER USING (true);

DO $$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'leagues', 'seasons', 'divisions', 'enrollments', 'weekly_pairings', 'matches',
    'match_score_confirmations', 'match_schedule_proposals', 'standings', 'playoff_brackets', 'playoff_bracket_matches',
    'gauntlet_runs', 'gauntlet_posts', 'gauntlet_entries', 'partner_preferences', 'partner_suggestions',
    'partner_requests', 'rating_history', 'honor_ratings', 'honor_scores', 'blocks', 'reports',
    'session_logs', 'session_health_metrics', 'club_memberships', 'follows', 'feed_posts', 'kudos',
    'feed_comments', 'challenges', 'challenge_participants', 'leaderboard_settings',
    'court_leaderboard_entries', 'consent_records', 'connected_apps', 'clips', 'ai_coach_jobs',
    'clip_analyses', 'drills', 'workout_logs'
  ] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', relation);
    IF EXISTS (
      SELECT FROM information_schema.columns
      WHERE table_schema = 'app' AND table_name = relation AND column_name = 'updated_at'
    ) THEN
      EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON app.%I
        FOR EACH ROW EXECUTE FUNCTION app.set_updated_at()', relation || '_set_updated_at', relation);
    END IF;
  END LOOP;
END;
$$;

-- Request role grants

GRANT SELECT ON app.leagues, app.seasons, app.divisions, app.enrollments, app.weekly_pairings,
  app.matches, app.match_score_confirmations, app.standings, app.playoff_brackets,
  app.playoff_bracket_matches, app.gauntlet_runs, app.gauntlet_entries, app.partner_preferences,
  app.partner_suggestions, app.partner_requests, app.rating_history, app.honor_ratings, app.blocks,
  app.session_logs, app.session_health_metrics, app.club_memberships, app.follows, app.kudos,
  app.challenges, app.challenge_participants, app.leaderboard_settings, app.court_leaderboard_entries,
  app.consent_records, app.connected_apps, app.clip_analyses, app.drills, app.workout_logs
  TO courtside_app;
GRANT SELECT (player_id, average, rating_count) ON app.honor_scores TO courtside_app;
GRANT SELECT (id, match_id, proposed_by, starts_at, ends_at, status, resolved_at, created_at),
  INSERT (match_id, proposed_by, starts_at, ends_at, booking_id), UPDATE (status)
  ON app.match_schedule_proposals TO courtside_app;
GRANT SELECT (id, author_id, kind, city, state, level_min, level_max, starts_at, ends_at, note, status,
  created_at, updated_at) ON app.gauntlet_posts TO courtside_app;
GRANT SELECT (id, reporter_id, target_type, target_id, reason, details, status, created_at, updated_at)
  ON app.reports TO courtside_app;
GRANT SELECT (id, author_id, kind, body, visibility, club_id, session_log_id, match_id, created_at,
  updated_at) ON app.feed_posts TO courtside_app;
GRANT SELECT (id, post_id, author_id, body, created_at, updated_at) ON app.feed_comments TO courtside_app;
GRANT SELECT (id, user_id, content_type, size_bytes, duration_ms, status, expires_at, created_at,
  updated_at) ON app.clips TO courtside_app;
GRANT SELECT (id, user_id, kind, clip_id, status, admitted_at, deadline_at, finished_at, failure_code,
  created_at, updated_at) ON app.ai_coach_jobs TO courtside_app;

GRANT INSERT (division_id, player_id, partner_id), UPDATE (status) ON app.enrollments TO courtside_app;
GRANT INSERT (match_id, reported_by, sets, winner_id)
  ON app.match_score_confirmations TO courtside_app;
GRANT INSERT (author_id, kind, city, state, level_min, level_max, starts_at, ends_at, note),
  UPDATE (kind, city, state, level_min, level_max, starts_at, ends_at, note, status)
  ON app.gauntlet_posts TO courtside_app;
GRANT INSERT (post_id, player_id), UPDATE (status) ON app.gauntlet_entries TO courtside_app;
GRANT INSERT (player_id, city, state, latitude, longitude, max_distance_miles, formats, availability,
    is_active),
  UPDATE (city, state, latitude, longitude, max_distance_miles, formats, availability, is_active),
  DELETE ON app.partner_preferences TO courtside_app;
GRANT INSERT (requester_id, recipient_id, message), UPDATE (status) ON app.partner_requests TO courtside_app;
GRANT INSERT (match_id, rater_id, ratee_id, score) ON app.honor_ratings TO courtside_app;
GRANT INSERT (blocker_id, blocked_id), DELETE ON app.blocks TO courtside_app;
GRANT INSERT (reporter_id, target_type, target_id, reason, details) ON app.reports TO courtside_app;
GRANT INSERT (player_id, session_type, source, external_id, starts_at, ends_at, match_id, booking_id,
    lesson_id),
  UPDATE (session_type, starts_at, ends_at, match_id, booking_id, lesson_id),
  DELETE ON app.session_logs TO courtside_app;
GRANT INSERT, UPDATE, DELETE ON app.session_health_metrics TO courtside_app;
GRANT INSERT (follower_id, followee_id, club_id), DELETE ON app.follows TO courtside_app;
GRANT INSERT (author_id, kind, body, visibility, club_id, session_log_id, match_id),
  UPDATE (body, visibility, club_id), DELETE ON app.feed_posts TO courtside_app;
GRANT INSERT (post_id, user_id), DELETE ON app.kudos TO courtside_app;
GRANT INSERT (post_id, author_id, body), UPDATE (body), DELETE ON app.feed_comments TO courtside_app;
GRANT INSERT (challenge_id, player_id), DELETE ON app.challenge_participants TO courtside_app;
GRANT INSERT (player_id, is_visible), UPDATE (is_visible) ON app.leaderboard_settings TO courtside_app;
GRANT INSERT (user_id, purpose, policy_version), UPDATE (revoked_at) ON app.consent_records TO courtside_app;
GRANT INSERT (user_id, provider, scopes), UPDATE (scopes, status), DELETE ON app.connected_apps
  TO courtside_app;
GRANT UPDATE (completed_at), DELETE ON app.drills TO courtside_app;
GRANT DELETE ON app.clip_analyses TO courtside_app;
GRANT INSERT (user_id, title, days_per_week, equipment, plan, notes, completed_at),
  UPDATE (title, days_per_week, equipment, plan, notes, completed_at), DELETE
  ON app.workout_logs TO courtside_app;

-- Request role policies: Compete

CREATE POLICY leagues_read ON app.leagues FOR SELECT TO courtside_app
  USING (is_public AND app.current_user_id() IS NOT NULL);
CREATE POLICY seasons_read ON app.seasons FOR SELECT TO courtside_app
  USING (status <> 'draft' AND EXISTS (SELECT FROM app.leagues l WHERE l.id = seasons.league_id));
CREATE POLICY divisions_read ON app.divisions FOR SELECT TO courtside_app
  USING (EXISTS (SELECT FROM app.seasons s WHERE s.id = divisions.season_id));

CREATE POLICY enrollments_read_own ON app.enrollments FOR SELECT TO courtside_app
  USING (app.current_user_id() IN (player_id, partner_id));
CREATE POLICY enrollments_insert_own ON app.enrollments FOR INSERT TO courtside_app
  WITH CHECK (
    player_id = app.current_user_id() AND status = 'pending'
    AND EXISTS (SELECT FROM app.player_profiles p WHERE p.user_id = enrollments.player_id)
    AND EXISTS (SELECT FROM app.user_roles r WHERE r.user_id = enrollments.player_id AND r.role = 'player')
    AND EXISTS (
      SELECT FROM app.divisions d JOIN app.seasons s ON s.id = d.season_id
      WHERE d.id = enrollments.division_id AND s.status = 'enrolling'
    )
    AND (partner_id IS NULL OR NOT app_private.is_blocked(partner_id))
  );
CREATE POLICY enrollments_cancel_own ON app.enrollments FOR UPDATE TO courtside_app
  USING (player_id = app.current_user_id() AND status IN ('pending', 'confirmed'))
  WITH CHECK (player_id = app.current_user_id() AND status = 'cancelled');

CREATE POLICY weekly_pairings_read_participants ON app.weekly_pairings FOR SELECT TO courtside_app
  USING (app.current_user_id() IN (player_a_id, player_b_id)
    AND NOT app_private.is_blocked(player_a_id) AND NOT app_private.is_blocked(player_b_id));
CREATE POLICY matches_read_participants ON app.matches FOR SELECT TO courtside_app
  USING (app.current_user_id() IN (player_a_id, player_b_id, partner_a_id, partner_b_id)
    AND NOT app_private.is_blocked(player_a_id) AND NOT app_private.is_blocked(player_b_id)
    AND NOT app_private.is_blocked(partner_a_id) AND NOT app_private.is_blocked(partner_b_id));

CREATE POLICY match_schedule_read ON app.match_schedule_proposals FOR SELECT TO courtside_app
  USING (EXISTS (SELECT FROM app.matches m WHERE m.id = match_schedule_proposals.match_id));
CREATE POLICY match_schedule_propose ON app.match_schedule_proposals FOR INSERT TO courtside_app
  WITH CHECK (
    proposed_by = app.current_user_id() AND status = 'pending'
    AND EXISTS (
      SELECT FROM app.matches m WHERE m.id = match_schedule_proposals.match_id
        AND m.status IN ('unscheduled', 'scheduled')
    )
    AND (booking_id IS NULL OR EXISTS (
      SELECT FROM app.court_bookings b WHERE b.id = match_schedule_proposals.booking_id
        AND b.player_id = app.current_user_id() AND b.status = 'confirmed'
        AND b.starts_at <= match_schedule_proposals.starts_at AND b.ends_at >= match_schedule_proposals.ends_at
    ))
  );
CREATE POLICY match_schedule_respond ON app.match_schedule_proposals FOR UPDATE TO courtside_app
  USING (status = 'pending' AND proposed_by <> app.current_user_id()
    AND EXISTS (SELECT FROM app.matches m WHERE m.id = match_schedule_proposals.match_id))
  WITH CHECK (
    status = 'declined' OR (status = 'accepted' AND app_private.is_proposal_booking_live(id) AND EXISTS (
      SELECT FROM app.matches m WHERE m.id = match_schedule_proposals.match_id
        AND m.status IN ('unscheduled', 'scheduled')
    ))
  );

CREATE POLICY match_scores_read_participants ON app.match_score_confirmations FOR SELECT TO courtside_app
  USING (EXISTS (SELECT FROM app.matches m WHERE m.id = match_score_confirmations.match_id));
CREATE POLICY match_scores_report ON app.match_score_confirmations FOR INSERT TO courtside_app
  WITH CHECK (
    reported_by = app.current_user_id() AND status = 'pending'
    AND EXISTS (
      SELECT FROM app.matches m WHERE m.id = match_score_confirmations.match_id
        AND m.status IN ('unscheduled', 'scheduled', 'awaiting_confirmation')
        AND match_score_confirmations.winner_id IN (m.player_a_id, m.player_b_id)
    )
  );
CREATE POLICY standings_read_division ON app.standings FOR SELECT TO courtside_app
  USING (NOT app_private.is_blocked(player_id) AND EXISTS (
    SELECT FROM app.enrollments e WHERE e.division_id = standings.division_id AND e.status = 'confirmed'
  ));
CREATE POLICY playoff_brackets_read_division ON app.playoff_brackets FOR SELECT TO courtside_app
  USING (EXISTS (
    SELECT FROM app.enrollments e WHERE e.division_id = playoff_brackets.division_id AND e.status = 'confirmed'
  ));
CREATE POLICY playoff_bracket_matches_read_division ON app.playoff_bracket_matches FOR SELECT TO courtside_app
  USING (NOT app_private.is_blocked(player_a_id) AND NOT app_private.is_blocked(player_b_id)
    AND EXISTS (SELECT FROM app.playoff_brackets b WHERE b.id = playoff_bracket_matches.bracket_id));

CREATE POLICY gauntlet_runs_read_own ON app.gauntlet_runs FOR SELECT TO courtside_app
  USING (player_id = app.current_user_id());
CREATE POLICY gauntlet_posts_read ON app.gauntlet_posts FOR SELECT TO courtside_app
  USING (author_id = app.current_user_id() OR (
    status = 'open' AND NOT is_hidden AND app_private.is_adult(app.current_user_id())
    AND app_private.is_adult(author_id) AND NOT app_private.is_blocked(author_id)
  ));
CREATE POLICY gauntlet_posts_insert_own ON app.gauntlet_posts FOR INSERT TO courtside_app
  WITH CHECK (
    author_id = app.current_user_id() AND status = 'open' AND app_private.is_adult(author_id)
    AND EXISTS (SELECT FROM app.user_roles r WHERE r.user_id = gauntlet_posts.author_id AND r.role = 'player')
  );
CREATE POLICY gauntlet_posts_update_own ON app.gauntlet_posts FOR UPDATE TO courtside_app
  USING (author_id = app.current_user_id())
  WITH CHECK (author_id = app.current_user_id() AND app_private.is_adult(author_id));

CREATE POLICY gauntlet_entries_read ON app.gauntlet_entries FOR SELECT TO courtside_app
  USING (player_id = app.current_user_id() OR (
    NOT app_private.is_blocked(player_id) AND EXISTS (
      SELECT FROM app.gauntlet_posts p
      WHERE p.id = gauntlet_entries.post_id AND p.author_id = app.current_user_id()
    )
  ));
CREATE POLICY gauntlet_entries_insert_own ON app.gauntlet_entries FOR INSERT TO courtside_app
  WITH CHECK (
    player_id = app.current_user_id() AND status = 'requested' AND app_private.is_adult(player_id)
    AND EXISTS (SELECT FROM app.user_roles r WHERE r.user_id = gauntlet_entries.player_id AND r.role = 'player')
    AND EXISTS (
      SELECT FROM app.gauntlet_posts p WHERE p.id = gauntlet_entries.post_id AND p.status = 'open'
        AND p.author_id <> gauntlet_entries.player_id
    )
  );
CREATE POLICY gauntlet_entries_update ON app.gauntlet_entries FOR UPDATE TO courtside_app
  USING (status IN ('requested', 'accepted') AND (player_id = app.current_user_id() OR EXISTS (
    SELECT FROM app.gauntlet_posts p
    WHERE p.id = gauntlet_entries.post_id AND p.author_id = app.current_user_id()
  )))
  WITH CHECK (
    (player_id = app.current_user_id() AND status = 'withdrawn')
    OR (status IN ('accepted', 'declined') AND app_private.is_adult(player_id)
      AND app_private.is_adult(app.current_user_id())
      AND NOT app_private.is_blocked(player_id) AND EXISTS (
        SELECT FROM app.gauntlet_posts p
        WHERE p.id = gauntlet_entries.post_id AND p.author_id = app.current_user_id()
      ))
  );

CREATE POLICY partner_preferences_own ON app.partner_preferences FOR ALL TO courtside_app
  USING (player_id = app.current_user_id())
  WITH CHECK (player_id = app.current_user_id() AND app_private.is_adult(player_id));
CREATE POLICY partner_suggestions_read_own ON app.partner_suggestions FOR SELECT TO courtside_app
  USING (
    player_id = app.current_user_id() AND expires_at > now() AND app_private.is_adult(player_id)
    AND app_private.is_adult(candidate_id) AND NOT app_private.is_blocked(candidate_id)
  );
CREATE POLICY partner_requests_read ON app.partner_requests FOR SELECT TO courtside_app
  USING (
    (requester_id = app.current_user_id() AND NOT app_private.is_blocked(recipient_id))
    OR (recipient_id = app.current_user_id() AND NOT app_private.is_blocked(requester_id))
  );
CREATE POLICY partner_requests_insert_own ON app.partner_requests FOR INSERT TO courtside_app
  WITH CHECK (
    requester_id = app.current_user_id() AND status = 'pending' AND app_private.is_adult(requester_id)
    AND app_private.is_adult(recipient_id) AND NOT app_private.is_blocked(recipient_id)
  );
CREATE POLICY partner_requests_update ON app.partner_requests FOR UPDATE TO courtside_app
  USING (status = 'pending' AND app.current_user_id() IN (requester_id, recipient_id))
  WITH CHECK (
    (requester_id = app.current_user_id() AND status = 'cancelled')
    OR (recipient_id = app.current_user_id() AND (status = 'declined' OR (
      status = 'accepted' AND app_private.is_adult(requester_id) AND app_private.is_adult(recipient_id)
      AND NOT app_private.is_blocked(requester_id)
    )))
  );

CREATE POLICY rating_history_read_own ON app.rating_history FOR SELECT TO courtside_app
  USING (player_id = app.current_user_id());

-- Ratees never see individual ratings, which keeps Honor Score contributors anonymous.
CREATE POLICY honor_ratings_read_given ON app.honor_ratings FOR SELECT TO courtside_app
  USING (rater_id = app.current_user_id());
CREATE POLICY honor_ratings_insert_own ON app.honor_ratings FOR INSERT TO courtside_app
  WITH CHECK (
    rater_id = app.current_user_id() AND EXISTS (
      SELECT FROM app.matches m WHERE m.id = honor_ratings.match_id AND m.status = 'confirmed'
        AND honor_ratings.ratee_id IN (m.player_a_id, m.player_b_id, m.partner_a_id, m.partner_b_id)
    )
  );
CREATE POLICY honor_scores_read ON app.honor_scores FOR SELECT TO courtside_app
  USING (rating_count >= 5 AND (player_id = app.current_user_id() OR (
    app_private.is_adult(app.current_user_id()) AND app_private.is_adult(player_id)
    AND NOT app_private.is_blocked(player_id)
  )));

CREATE POLICY blocks_read_own ON app.blocks FOR SELECT TO courtside_app
  USING (blocker_id = app.current_user_id());
CREATE POLICY blocks_insert_own ON app.blocks FOR INSERT TO courtside_app
  WITH CHECK (blocker_id = app.current_user_id());
CREATE POLICY blocks_delete_own ON app.blocks FOR DELETE TO courtside_app
  USING (blocker_id = app.current_user_id());
CREATE POLICY reports_read_own ON app.reports FOR SELECT TO courtside_app
  USING (reporter_id = app.current_user_id());
CREATE POLICY reports_insert_own ON app.reports FOR INSERT TO courtside_app
  WITH CHECK (reporter_id = app.current_user_id() AND status = 'open');

-- Request role policies: Activity and Social

CREATE POLICY session_logs_read_own ON app.session_logs FOR SELECT TO courtside_app
  USING (player_id = app.current_user_id());
CREATE POLICY session_logs_insert_own ON app.session_logs FOR INSERT TO courtside_app
  WITH CHECK (
    player_id = app.current_user_id()
    AND (source NOT IN ('apple_health', 'health_connect')
      OR app_private.has_consent(player_id, 'health_data'))
    AND (match_id IS NULL OR EXISTS (SELECT FROM app.matches m WHERE m.id = session_logs.match_id))
    AND (booking_id IS NULL OR EXISTS (SELECT FROM app.court_bookings b WHERE b.id = session_logs.booking_id))
    AND (lesson_id IS NULL OR EXISTS (SELECT FROM app.coach_lessons l WHERE l.id = session_logs.lesson_id))
  );
CREATE POLICY session_logs_update_own ON app.session_logs FOR UPDATE TO courtside_app
  USING (player_id = app.current_user_id())
  WITH CHECK (
    player_id = app.current_user_id()
    AND (source NOT IN ('apple_health', 'health_connect')
      OR app_private.has_consent(player_id, 'health_data'))
    AND (match_id IS NULL OR app_private.is_match_participant(match_id))
    AND (booking_id IS NULL OR EXISTS (SELECT FROM app.court_bookings b WHERE b.id = session_logs.booking_id))
    AND (lesson_id IS NULL OR EXISTS (SELECT FROM app.coach_lessons l WHERE l.id = session_logs.lesson_id))
  );
CREATE POLICY session_logs_delete_own ON app.session_logs FOR DELETE TO courtside_app
  USING (player_id = app.current_user_id());

CREATE POLICY session_health_read_own ON app.session_health_metrics FOR SELECT TO courtside_app
  USING (player_id = app.current_user_id());
CREATE POLICY session_health_insert_own ON app.session_health_metrics FOR INSERT TO courtside_app
  WITH CHECK (player_id = app.current_user_id() AND app_private.has_consent(player_id, 'health_data'));
CREATE POLICY session_health_update_own ON app.session_health_metrics FOR UPDATE TO courtside_app
  USING (player_id = app.current_user_id())
  WITH CHECK (player_id = app.current_user_id() AND app_private.has_consent(player_id, 'health_data'));
CREATE POLICY session_health_delete_own ON app.session_health_metrics FOR DELETE TO courtside_app
  USING (player_id = app.current_user_id());

CREATE POLICY club_memberships_read_own ON app.club_memberships FOR SELECT TO courtside_app
  USING (user_id = app.current_user_id());

CREATE POLICY follows_read_parties ON app.follows FOR SELECT TO courtside_app
  USING (app.current_user_id() IN (follower_id, followee_id));
CREATE POLICY follows_insert_own ON app.follows FOR INSERT TO courtside_app
  WITH CHECK (
    follower_id = app.current_user_id() AND app_private.is_adult(follower_id)
    AND (followee_id IS NULL OR (
      app_private.is_adult(followee_id)
      AND NOT app_private.is_blocked(followee_id)
    ))
    AND (club_id IS NULL OR EXISTS (SELECT FROM app.clubs c WHERE c.id = follows.club_id))
  );
CREATE POLICY follows_delete_parties ON app.follows FOR DELETE TO courtside_app
  USING (app.current_user_id() IN (follower_id, followee_id));

CREATE POLICY feed_posts_read ON app.feed_posts FOR SELECT TO courtside_app
  USING (author_id = app.current_user_id() OR (
    app.current_user_id() IS NOT NULL AND NOT is_hidden AND app_private.is_adult(author_id)
    AND NOT app_private.is_blocked(author_id)
    AND (
      visibility = 'public'
      OR (visibility = 'followers' AND EXISTS (
        SELECT FROM app.follows f
        WHERE f.follower_id = app.current_user_id() AND f.followee_id = feed_posts.author_id
      ))
      OR (visibility = 'club' AND EXISTS (
        SELECT FROM app.club_memberships m WHERE m.user_id = app.current_user_id()
          AND m.club_id = feed_posts.club_id AND m.status = 'active'
      ))
    )
  ));
CREATE POLICY feed_posts_insert_own ON app.feed_posts FOR INSERT TO courtside_app
  WITH CHECK (
    author_id = app.current_user_id()
    AND (visibility <> 'club' OR EXISTS (
      SELECT FROM app.club_memberships m WHERE m.user_id = feed_posts.author_id
        AND m.club_id = feed_posts.club_id AND m.status = 'active'
    ))
    AND (session_log_id IS NULL OR EXISTS (
      SELECT FROM app.session_logs s WHERE s.id = feed_posts.session_log_id
    ))
    AND (match_id IS NULL OR EXISTS (
      SELECT FROM app.matches m WHERE m.id = feed_posts.match_id AND m.status = 'confirmed'
    ))
  );
CREATE POLICY feed_posts_update_own ON app.feed_posts FOR UPDATE TO courtside_app
  USING (author_id = app.current_user_id())
  WITH CHECK (
    author_id = app.current_user_id()
    AND (visibility <> 'club' OR EXISTS (
      SELECT FROM app.club_memberships m WHERE m.user_id = feed_posts.author_id
        AND m.club_id = feed_posts.club_id AND m.status = 'active'
    ))
  );
CREATE POLICY feed_posts_delete_own ON app.feed_posts FOR DELETE TO courtside_app
  USING (author_id = app.current_user_id());

-- The feed_posts subqueries apply the reader's post visibility.
CREATE POLICY kudos_read ON app.kudos FOR SELECT TO courtside_app
  USING (NOT app_private.is_blocked(user_id)
    AND EXISTS (SELECT FROM app.feed_posts p WHERE p.id = kudos.post_id));
CREATE POLICY kudos_insert_own ON app.kudos FOR INSERT TO courtside_app
  WITH CHECK (
    user_id = app.current_user_id() AND app_private.is_adult(user_id)
    AND EXISTS (SELECT FROM app.feed_posts p WHERE p.id = kudos.post_id)
  );
CREATE POLICY kudos_delete_own ON app.kudos FOR DELETE TO courtside_app
  USING (user_id = app.current_user_id());
CREATE POLICY feed_comments_read ON app.feed_comments FOR SELECT TO courtside_app
  USING (author_id = app.current_user_id() OR (
    NOT is_hidden AND app_private.is_adult(author_id) AND NOT app_private.is_blocked(author_id)
    AND EXISTS (SELECT FROM app.feed_posts p WHERE p.id = feed_comments.post_id)
  ));
CREATE POLICY feed_comments_insert_own ON app.feed_comments FOR INSERT TO courtside_app
  WITH CHECK (
    author_id = app.current_user_id() AND app_private.is_adult(author_id)
    AND EXISTS (SELECT FROM app.feed_posts p WHERE p.id = feed_comments.post_id)
  );
CREATE POLICY feed_comments_update_own ON app.feed_comments FOR UPDATE TO courtside_app
  USING (author_id = app.current_user_id()
    AND EXISTS (SELECT FROM app.feed_posts p WHERE p.id = feed_comments.post_id))
  WITH CHECK (author_id = app.current_user_id());
CREATE POLICY feed_comments_delete ON app.feed_comments FOR DELETE TO courtside_app
  USING (author_id = app.current_user_id() OR EXISTS (
    SELECT FROM app.feed_posts p WHERE p.id = feed_comments.post_id AND p.author_id = app.current_user_id()
  ));

CREATE POLICY challenges_read ON app.challenges FOR SELECT TO courtside_app
  USING (is_published AND app.current_user_id() IS NOT NULL);
CREATE POLICY challenge_participants_read_own ON app.challenge_participants FOR SELECT TO courtside_app
  USING (player_id = app.current_user_id());
CREATE POLICY challenge_participants_join ON app.challenge_participants FOR INSERT TO courtside_app
  WITH CHECK (
    player_id = app.current_user_id()
    AND EXISTS (SELECT FROM app.user_roles r WHERE r.user_id = challenge_participants.player_id AND r.role = 'player')
    AND EXISTS (
      SELECT FROM app.challenges c WHERE c.id = challenge_participants.challenge_id AND c.ends_at > now()
    )
  );
CREATE POLICY challenge_participants_leave ON app.challenge_participants FOR DELETE TO courtside_app
  USING (player_id = app.current_user_id());

CREATE POLICY leaderboard_settings_own ON app.leaderboard_settings FOR ALL TO courtside_app
  USING (player_id = app.current_user_id())
  WITH CHECK (player_id = app.current_user_id() AND (NOT is_visible OR app_private.is_adult(player_id)));
CREATE POLICY court_leaderboard_read ON app.court_leaderboard_entries FOR SELECT TO courtside_app
  USING (player_id = app.current_user_id() OR (
    app.current_user_id() IS NOT NULL AND app_private.is_adult(player_id)
    AND app_private.is_on_leaderboards(player_id) AND NOT app_private.is_blocked(player_id)
  ));

-- Request role policies: AI Coach, consent and connected apps

CREATE POLICY consent_read_own ON app.consent_records FOR SELECT TO courtside_app
  USING (user_id = app.current_user_id());
CREATE POLICY consent_grant_own ON app.consent_records FOR INSERT TO courtside_app
  WITH CHECK (user_id = app.current_user_id() AND app_private.is_adult(user_id));
CREATE POLICY consent_revoke_own ON app.consent_records FOR UPDATE TO courtside_app
  USING (user_id = app.current_user_id() AND revoked_at IS NULL)
  WITH CHECK (user_id = app.current_user_id() AND revoked_at IS NOT NULL);
CREATE POLICY connected_apps_read_own ON app.connected_apps FOR SELECT TO courtside_app
  USING (user_id = app.current_user_id());
CREATE POLICY connected_apps_insert_own ON app.connected_apps FOR INSERT TO courtside_app
  WITH CHECK (user_id = app.current_user_id() AND app_private.has_consent(user_id,
    CASE WHEN provider IN ('apple_health', 'health_connect') THEN 'health_data' ELSE 'calendar' END));
CREATE POLICY connected_apps_update_own ON app.connected_apps FOR UPDATE TO courtside_app
  USING (user_id = app.current_user_id())
  WITH CHECK (user_id = app.current_user_id() AND (status = 'revoked' OR app_private.has_consent(user_id,
    CASE WHEN provider IN ('apple_health', 'health_connect') THEN 'health_data' ELSE 'calendar' END)));
CREATE POLICY connected_apps_delete_own ON app.connected_apps FOR DELETE TO courtside_app
  USING (user_id = app.current_user_id());

CREATE POLICY clips_read_own ON app.clips FOR SELECT TO courtside_app
  USING (user_id = app.current_user_id() AND status <> 'deleted');
CREATE POLICY ai_coach_jobs_read_own ON app.ai_coach_jobs FOR SELECT TO courtside_app
  USING (user_id = app.current_user_id() AND deleted_at IS NULL AND (kind <> 'clip_analysis' OR EXISTS (
    SELECT FROM app.clips c WHERE c.id = ai_coach_jobs.clip_id
  )));
CREATE POLICY clip_analyses_read_own ON app.clip_analyses FOR SELECT TO courtside_app
  USING (user_id = app.current_user_id() AND app_private.has_consent(user_id, 'video_analysis')
    AND app_private.is_clip_usable(clip_id) AND app_private.is_job_feedback_visible(job_id));
CREATE POLICY clip_analyses_delete_own ON app.clip_analyses FOR DELETE TO courtside_app
  USING (user_id = app.current_user_id());
CREATE POLICY drills_feedback ON app.drills AS RESTRICTIVE FOR SELECT TO courtside_app
  USING (app_private.is_job_feedback_visible(job_id));
CREATE POLICY workout_logs_feedback ON app.workout_logs AS RESTRICTIVE FOR SELECT TO courtside_app
  USING (app_private.is_job_feedback_visible(job_id));
CREATE POLICY drills_read_own ON app.drills FOR SELECT TO courtside_app
  USING (user_id = app.current_user_id());
CREATE POLICY drills_update_own ON app.drills FOR UPDATE TO courtside_app
  USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());
CREATE POLICY drills_delete_own ON app.drills FOR DELETE TO courtside_app
  USING (user_id = app.current_user_id());
CREATE POLICY workout_logs_own ON app.workout_logs FOR ALL TO courtside_app
  USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());

-- Service role: no DELETE anywhere, and no access to health metrics.

GRANT SELECT, INSERT, UPDATE ON app.leagues, app.seasons, app.divisions, app.enrollments,
  app.weekly_pairings, app.matches, app.match_score_confirmations, app.standings, app.playoff_brackets,
  app.playoff_bracket_matches, app.gauntlet_runs, app.gauntlet_posts, app.gauntlet_entries,
  app.partner_suggestions, app.rating_history, app.honor_scores, app.reports, app.club_memberships,
  app.feed_posts, app.challenges, app.challenge_participants, app.court_leaderboard_entries,
  app.match_schedule_proposals TO courtside_service;
GRANT SELECT, INSERT ON app.clips, app.ai_coach_jobs, app.clip_analyses TO courtside_service;
GRANT UPDATE (status, content_type, size_bytes, duration_ms, expires_at) ON app.clips TO courtside_service;
GRANT UPDATE (status, published_at, lease_owner, lease_expires_at, attempts, finished_at, failure_code,
  reserved_cost_microusd, actual_cost_microusd) ON app.ai_coach_jobs TO courtside_service;
GRANT SELECT ON app.partner_requests, app.honor_ratings, app.blocks, app.kudos, app.follows,
  app.leaderboard_settings, app.connected_apps TO courtside_service;
GRANT SELECT, UPDATE (courtside_rating) ON app.partner_preferences TO courtside_service;
GRANT SELECT, UPDATE (is_hidden) ON app.feed_comments TO courtside_service;
GRANT SELECT, UPDATE (is_flagged) ON app.session_logs TO courtside_service;
GRANT SELECT, INSERT, UPDATE (revoked_at) ON app.consent_records TO courtside_service;
GRANT SELECT, INSERT ON app.drills, app.workout_logs TO courtside_service;

DO $$
DECLARE
  grant_row record;
BEGIN
  FOR grant_row IN
    SELECT c.relname AS relation, p.command
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE')) AS p(command)
    WHERE n.nspname = 'app' AND c.relname = ANY (ARRAY[
      'leagues', 'seasons', 'divisions', 'enrollments', 'weekly_pairings', 'matches',
      'match_score_confirmations', 'match_schedule_proposals', 'standings', 'playoff_brackets', 'playoff_bracket_matches',
      'gauntlet_runs', 'gauntlet_posts', 'gauntlet_entries', 'partner_preferences',
      'partner_suggestions', 'partner_requests', 'rating_history', 'honor_ratings', 'honor_scores',
      'blocks', 'reports', 'session_logs', 'club_memberships', 'follows', 'feed_posts', 'kudos',
      'feed_comments', 'challenges', 'challenge_participants', 'leaderboard_settings',
      'court_leaderboard_entries', 'consent_records', 'connected_apps', 'clips', 'ai_coach_jobs',
      'clip_analyses', 'drills', 'workout_logs'
    ])
    AND (has_table_privilege('courtside_service', c.oid, p.command)
      OR (p.command <> 'SELECT' AND has_any_column_privilege('courtside_service', c.oid, p.command)))
  LOOP
    EXECUTE format('CREATE POLICY %I ON app.%I FOR %s TO courtside_service %s',
      grant_row.relation || '_service_' || lower(grant_row.command), grant_row.relation,
      grant_row.command,
      CASE grant_row.command
        WHEN 'SELECT' THEN 'USING (true)'
        WHEN 'INSERT' THEN 'WITH CHECK (true)'
        ELSE 'USING (true) WITH CHECK (true)'
      END);
  END LOOP;
END;
$$;

-- Restrictive policies narrow the service writes above.
CREATE POLICY clips_service_consent ON app.clips AS RESTRICTIVE FOR INSERT TO courtside_service
  WITH CHECK (app_private.has_consent(user_id, 'video_analysis'));
CREATE POLICY ai_coach_jobs_service_consent ON app.ai_coach_jobs AS RESTRICTIVE FOR INSERT TO courtside_service
  WITH CHECK (kind <> 'clip_analysis' OR app_private.is_clip_usable(clip_id));
CREATE POLICY ai_coach_jobs_service_progress ON app.ai_coach_jobs AS RESTRICTIVE FOR UPDATE TO courtside_service
  USING (true)
  WITH CHECK (status IN ('failed', 'expired')
    OR (deleted_at IS NULL AND (kind <> 'clip_analysis' OR app_private.is_clip_usable(clip_id))));
CREATE POLICY clip_analyses_service_consent ON app.clip_analyses AS RESTRICTIVE FOR INSERT TO courtside_service
  WITH CHECK (app_private.is_clip_usable(clip_id) AND app_private.is_job_feedback_visible(job_id));
CREATE POLICY drills_service_consent ON app.drills AS RESTRICTIVE FOR INSERT TO courtside_service
  WITH CHECK (app_private.is_job_feedback_visible(job_id));
CREATE POLICY workout_logs_service_consent ON app.workout_logs AS RESTRICTIVE FOR INSERT TO courtside_service
  WITH CHECK (app_private.is_job_feedback_visible(job_id));
CREATE POLICY court_leaderboard_service_opt_in ON app.court_leaderboard_entries
  AS RESTRICTIVE FOR INSERT TO courtside_service
  WITH CHECK (app_private.is_on_leaderboards(player_id));

COMMIT;
