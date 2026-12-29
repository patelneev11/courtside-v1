BEGIN;

ALTER TABLE app.challenges
  DROP CONSTRAINT challenges_metric_check,
  ADD CONSTRAINT challenges_metric_check
    CHECK (metric IN ('court_hours', 'sessions', 'skill_score', 'court_time_minutes', 'sessions_count',
      'verified_wins', 'streak_days', 'club_hours')),
  ADD COLUMN description text,
  ADD COLUMN badge_label text;

CREATE TABLE app.leaderboard_point_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  source_type text NOT NULL
    CHECK (source_type IN ('match_win', 'match_played', 'session_logged', 'challenge_completed', 'gauntlet_win')),
  source_id uuid NOT NULL,
  points integer NOT NULL CHECK (points > 0),
  club_id uuid REFERENCES app.clubs(id) ON DELETE SET NULL,
  city text,
  state text,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((city IS NULL) = (state IS NULL)),
  UNIQUE (player_id, source_type, source_id)
);

CREATE INDEX leaderboard_point_ledger_time_idx ON app.leaderboard_point_ledger (occurred_at DESC, player_id);
CREATE INDEX leaderboard_point_ledger_player_time_idx ON app.leaderboard_point_ledger (player_id, occurred_at DESC);
CREATE INDEX leaderboard_point_ledger_city_time_idx
  ON app.leaderboard_point_ledger (state, city, occurred_at DESC) WHERE city IS NOT NULL;
CREATE INDEX leaderboard_point_ledger_club_time_idx
  ON app.leaderboard_point_ledger (club_id, occurred_at DESC) WHERE club_id IS NOT NULL;

ALTER TABLE app.leaderboard_point_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.leaderboard_point_ledger FORCE ROW LEVEL SECURITY;
CREATE POLICY leaderboard_point_ledger_owner ON app.leaderboard_point_ledger
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT ON app.leaderboard_point_ledger TO courtside_app;
CREATE POLICY leaderboard_point_ledger_read ON app.leaderboard_point_ledger
  FOR SELECT TO courtside_app USING (
    player_id = app.current_user_id() OR (
      app.current_user_id() IS NOT NULL AND app_private.is_adult(player_id)
      AND app_private.is_on_leaderboards(player_id) AND NOT app_private.is_blocked(player_id)
    )
  );

GRANT SELECT, INSERT ON app.leaderboard_point_ledger TO courtside_service;
CREATE POLICY leaderboard_point_ledger_service_read ON app.leaderboard_point_ledger
  FOR SELECT TO courtside_service USING (true);
CREATE POLICY leaderboard_point_ledger_service_insert ON app.leaderboard_point_ledger
  FOR INSERT TO courtside_service WITH CHECK (true);

CREATE POLICY challenge_participants_read_leaderboard ON app.challenge_participants
  FOR SELECT TO courtside_app USING (
    app.current_user_id() IS NOT NULL AND app_private.is_adult(player_id)
    AND app_private.is_on_leaderboards(player_id) AND NOT app_private.is_blocked(player_id)
  );

CREATE VIEW app.leaderboard_weekly WITH (security_invoker = true) AS
  SELECT player_id, sum(points) AS total_points, count(*) AS activity_count,
    max(occurred_at) AS last_activity_at,
    dense_rank() OVER (ORDER BY sum(points) DESC, max(occurred_at) ASC) AS rank
  FROM app.leaderboard_point_ledger
  WHERE occurred_at >= now() - interval '7 days'
  GROUP BY player_id;

CREATE VIEW app.leaderboard_monthly WITH (security_invoker = true) AS
  SELECT player_id, sum(points) AS total_points, count(*) AS activity_count,
    max(occurred_at) AS last_activity_at,
    dense_rank() OVER (ORDER BY sum(points) DESC, max(occurred_at) ASC) AS rank
  FROM app.leaderboard_point_ledger
  WHERE occurred_at >= now() - interval '30 days'
  GROUP BY player_id;

CREATE VIEW app.leaderboard_all_time WITH (security_invoker = true) AS
  SELECT player_id, sum(points) AS total_points, count(*) AS activity_count,
    max(occurred_at) AS last_activity_at,
    dense_rank() OVER (ORDER BY sum(points) DESC, max(occurred_at) ASC) AS rank
  FROM app.leaderboard_point_ledger
  GROUP BY player_id;

CREATE VIEW app.challenge_leaderboard WITH (security_invoker = true) AS
  SELECT cp.challenge_id, c.title, c.metric, c.target, c.cadence, cp.player_id, cp.progress, cp.completed_at,
    dense_rank() OVER (PARTITION BY cp.challenge_id
      ORDER BY cp.progress DESC, cp.completed_at ASC NULLS LAST, cp.created_at ASC) AS rank
  FROM app.challenge_participants cp
  JOIN app.challenges c ON c.id = cp.challenge_id
  WHERE c.is_published;

GRANT SELECT ON app.leaderboard_weekly, app.leaderboard_monthly, app.leaderboard_all_time,
  app.challenge_leaderboard TO courtside_app, courtside_service;

ALTER TABLE app.clips
  ADD COLUMN storage_bucket text,
  ADD COLUMN original_filename text,
  ADD COLUMN sha256_checksum text CHECK (sha256_checksum ~ '^[0-9a-f]{64}$'),
  ADD COLUMN width_px integer CHECK (width_px > 0),
  ADD COLUMN height_px integer CHECK (height_px > 0),
  ADD COLUMN fps numeric(6,2) CHECK (fps > 0 AND fps <> 'NaN'::numeric),
  ADD COLUMN frame_count integer CHECK (frame_count > 0),
  ADD COLUMN codec text,
  ADD COLUMN upload_completed_at timestamptz;

GRANT INSERT (storage_bucket, original_filename, sha256_checksum) ON app.clips TO courtside_app;
GRANT UPDATE (width_px, height_px, fps, frame_count, codec, upload_completed_at) ON app.clips TO courtside_service;

CREATE OR REPLACE FUNCTION app.purge_clip(wanted uuid) RETURNS void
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
  UPDATE app.clips SET status = 'deleted', storage_key = NULL, purged_at = now(),
    storage_bucket = NULL, original_filename = NULL, sha256_checksum = NULL,
    width_px = NULL, height_px = NULL, fps = NULL, frame_count = NULL, codec = NULL,
    upload_completed_at = NULL WHERE id = wanted;
END;
$$;

ALTER TABLE app.clip_analyses
  ADD CONSTRAINT clip_analyses_id_clip_user_key UNIQUE (id, clip_id, user_id);

CREATE TABLE app.clip_analysis_frames (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  analysis_id uuid NOT NULL,
  clip_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  frame_index integer NOT NULL CHECK (frame_index >= 0),
  timestamp_ms integer NOT NULL CHECK (timestamp_ms >= 0),
  stroke_phase text CHECK (stroke_phase IN ('ready', 'unit_turn', 'backswing', 'forward_swing',
    'contact', 'follow_through', 'recovery')),
  landmarks jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(landmarks) = 'array'),
  kinematics jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(kinematics) = 'object'),
  hud_annotations jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(hud_annotations) = 'array'),
  confidence numeric(4,3) CHECK (confidence BETWEEN 0 AND 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (analysis_id, clip_id, user_id) REFERENCES app.clip_analyses(id, clip_id, user_id) ON DELETE CASCADE,
  UNIQUE (analysis_id, frame_index)
);

CREATE INDEX clip_analysis_frames_analysis_time_idx ON app.clip_analysis_frames (analysis_id, timestamp_ms);
CREATE INDEX clip_analysis_frames_user_idx ON app.clip_analysis_frames (user_id, analysis_id);

ALTER TABLE app.clip_analysis_frames ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.clip_analysis_frames FORCE ROW LEVEL SECURITY;
CREATE POLICY clip_analysis_frames_owner ON app.clip_analysis_frames
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, DELETE ON app.clip_analysis_frames TO courtside_app;
CREATE POLICY clip_analysis_frames_read_own ON app.clip_analysis_frames
  FOR SELECT TO courtside_app USING (
    user_id = app.current_user_id() AND app_private.has_consent(user_id, 'video_analysis')
    AND app_private.is_clip_usable(clip_id) AND EXISTS (
      SELECT FROM app.clip_analyses a
      WHERE a.id = clip_analysis_frames.analysis_id AND app_private.is_job_feedback_visible(a.job_id)
    )
  );
CREATE POLICY clip_analysis_frames_delete_own ON app.clip_analysis_frames
  FOR DELETE TO courtside_app USING (user_id = app.current_user_id());

GRANT SELECT, INSERT ON app.clip_analysis_frames TO courtside_service;
CREATE POLICY clip_analysis_frames_service_read ON app.clip_analysis_frames
  FOR SELECT TO courtside_service USING (true);
CREATE POLICY clip_analysis_frames_service_insert ON app.clip_analysis_frames
  FOR INSERT TO courtside_service WITH CHECK (true);
CREATE POLICY clip_analysis_frames_service_consent ON app.clip_analysis_frames
  AS RESTRICTIVE FOR INSERT TO courtside_service
  WITH CHECK (app_private.has_consent(user_id, 'video_analysis') AND app_private.is_clip_usable(clip_id));

CREATE TABLE app.public_parks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  neighborhood text NOT NULL,
  city text NOT NULL DEFAULT 'Chicago',
  city_slug text NOT NULL DEFAULT 'chicago' CHECK (city_slug ~ '^[a-z0-9-]+$'),
  state text NOT NULL DEFAULT 'IL',
  rollout_status text NOT NULL DEFAULT 'active' CHECK (rollout_status IN ('active', 'ready', 'planned')),
  address text,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  court_count integer NOT NULL CHECK (court_count > 0),
  surface text NOT NULL CHECK (surface IN ('hard', 'clay', 'grass', 'carpet', 'indoor_hard')),
  venue_type text NOT NULL DEFAULT 'outdoor' CHECK (venue_type IN ('outdoor', 'indoor', 'mixed')),
  has_lights boolean NOT NULL DEFAULT false,
  amenities text[] NOT NULL DEFAULT '{}',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX public_parks_city_neighborhood_idx ON app.public_parks (state, city, neighborhood) WHERE is_active;
CREATE INDEX public_parks_city_rollout_idx ON app.public_parks (city_slug, rollout_status, neighborhood) WHERE is_active;
CREATE INDEX public_parks_coords_idx ON app.public_parks (latitude, longitude) WHERE is_active;

ALTER TABLE app.public_parks ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.public_parks FORCE ROW LEVEL SECURITY;
CREATE POLICY public_parks_owner ON app.public_parks
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT ON app.public_parks TO courtside_app;
CREATE POLICY public_parks_read_active ON app.public_parks
  FOR SELECT TO courtside_app USING (is_active);

GRANT SELECT, INSERT, UPDATE ON app.public_parks TO courtside_service;
CREATE POLICY public_parks_service_read ON app.public_parks
  FOR SELECT TO courtside_service USING (true);
CREATE POLICY public_parks_service_insert ON app.public_parks
  FOR INSERT TO courtside_service WITH CHECK (true);
CREATE POLICY public_parks_service_update ON app.public_parks
  FOR UPDATE TO courtside_service USING (true) WITH CHECK (true);

CREATE TABLE app.public_park_courts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  park_id uuid NOT NULL REFERENCES app.public_parks(id) ON DELETE CASCADE,
  court_number text NOT NULL,
  surface text NOT NULL CHECK (surface IN ('hard', 'clay', 'grass', 'carpet', 'indoor_hard')),
  venue_type text NOT NULL DEFAULT 'outdoor' CHECK (venue_type IN ('outdoor', 'indoor')),
  has_lights boolean NOT NULL DEFAULT false,
  has_wall boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (park_id, court_number),
  UNIQUE (park_id, id)
);

ALTER TABLE app.public_park_courts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.public_park_courts FORCE ROW LEVEL SECURITY;
CREATE POLICY public_park_courts_owner ON app.public_park_courts
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT ON app.public_park_courts TO courtside_app;
CREATE POLICY public_park_courts_read_active ON app.public_park_courts
  FOR SELECT TO courtside_app USING (is_active AND EXISTS (
    SELECT FROM app.public_parks p WHERE p.id = public_park_courts.park_id AND p.is_active
  ));

GRANT SELECT, INSERT, UPDATE ON app.public_park_courts TO courtside_service;
CREATE POLICY public_park_courts_service_read ON app.public_park_courts
  FOR SELECT TO courtside_service USING (true);
CREATE POLICY public_park_courts_service_insert ON app.public_park_courts
  FOR INSERT TO courtside_service WITH CHECK (true);
CREATE POLICY public_park_courts_service_update ON app.public_park_courts
  FOR UPDATE TO courtside_service USING (true) WITH CHECK (true);

CREATE TRIGGER public_parks_updated_at BEFORE UPDATE ON app.public_parks
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER public_park_courts_updated_at BEFORE UPDATE ON app.public_park_courts
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

CREATE TABLE app.public_court_checkins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  park_id uuid NOT NULL REFERENCES app.public_parks(id) ON DELETE CASCADE,
  court_id uuid,
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  availability_status text NOT NULL CHECK (availability_status IN ('open', 'busy', 'full', 'closed')),
  open_courts_estimate integer CHECK (open_courts_estimate >= 0),
  wait_minutes integer CHECK (wait_minutes BETWEEN 0 AND 240),
  surface_condition text NOT NULL DEFAULT 'dry'
    CHECK (surface_condition IN ('dry', 'damp', 'wet', 'icy', 'unplayable')),
  notes text CHECK (char_length(notes) <= 280),
  checked_in_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '2 hours'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > checked_in_at AND expires_at <= checked_in_at + interval '6 hours'),
  FOREIGN KEY (park_id, court_id) REFERENCES app.public_park_courts(park_id, id) ON DELETE CASCADE
);

CREATE INDEX public_court_checkins_park_recent_idx ON app.public_court_checkins (park_id, checked_in_at DESC);
CREATE INDEX public_court_checkins_park_expires_idx ON app.public_court_checkins (park_id, expires_at DESC);
CREATE INDEX public_court_checkins_player_idx ON app.public_court_checkins (player_id, checked_in_at DESC);

ALTER TABLE app.public_court_checkins ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.public_court_checkins FORCE ROW LEVEL SECURITY;
CREATE POLICY public_court_checkins_owner ON app.public_court_checkins
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, DELETE ON app.public_court_checkins TO courtside_app;
CREATE POLICY public_court_checkins_read ON app.public_court_checkins
  FOR SELECT TO courtside_app USING (
    player_id = app.current_user_id() OR (
      app.current_user_id() IS NOT NULL AND expires_at > now()
      AND app_private.is_adult(player_id) AND NOT app_private.is_blocked(player_id)
      AND EXISTS (
        SELECT FROM app.public_parks p WHERE p.id = public_court_checkins.park_id AND p.is_active
      ) AND (court_id IS NULL OR EXISTS (
        SELECT FROM app.public_park_courts c WHERE c.id = public_court_checkins.court_id AND c.is_active
      ))
    )
  );
CREATE POLICY public_court_checkins_insert_own ON app.public_court_checkins
  FOR INSERT TO courtside_app WITH CHECK (
    player_id = app.current_user_id() AND app_private.is_adult(player_id)
    AND checked_in_at <= now()
    AND EXISTS (SELECT FROM app.user_roles r WHERE r.user_id = public_court_checkins.player_id AND r.role = 'player')
    AND EXISTS (
      SELECT FROM app.public_parks p WHERE p.id = public_court_checkins.park_id AND p.is_active
    ) AND (court_id IS NULL OR EXISTS (
      SELECT FROM app.public_park_courts c WHERE c.id = public_court_checkins.court_id AND c.is_active
    ))
  );
CREATE POLICY public_court_checkins_delete_own ON app.public_court_checkins
  FOR DELETE TO courtside_app USING (player_id = app.current_user_id());

GRANT SELECT, INSERT ON app.public_court_checkins TO courtside_service;
CREATE POLICY public_court_checkins_service_read ON app.public_court_checkins
  FOR SELECT TO courtside_service USING (true);
CREATE POLICY public_court_checkins_service_insert ON app.public_court_checkins
  FOR INSERT TO courtside_service WITH CHECK (true);

CREATE VIEW app.public_park_live_status WITH (security_invoker = true) AS
  SELECT DISTINCT ON (c.park_id) c.park_id, c.court_id, c.availability_status, c.open_courts_estimate,
    c.wait_minutes, c.surface_condition, c.notes, c.checked_in_at, c.expires_at
  FROM app.public_court_checkins c
  JOIN app.public_parks p ON p.id = c.park_id
  LEFT JOIN app.public_park_courts pc ON pc.park_id = c.park_id AND pc.id = c.court_id
  WHERE c.expires_at > now() AND p.is_active AND (c.court_id IS NULL OR pc.is_active)
  ORDER BY c.park_id, c.checked_in_at DESC, c.id;

GRANT SELECT ON app.public_park_live_status TO courtside_app, courtside_service;

CREATE TABLE app.public_court_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  park_id uuid NOT NULL REFERENCES app.public_parks(id) ON DELETE CASCADE,
  court_id uuid,
  host_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at AND ends_at <= starts_at + interval '6 hours'),
  max_players smallint NOT NULL DEFAULT 4 CHECK (max_players BETWEEN 2 AND 16),
  participant_count smallint NOT NULL DEFAULT 0 CHECK (participant_count BETWEEN 0 AND max_players),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'full', 'cancelled', 'completed')),
  preferred_playstyle text CHECK (preferred_playstyle IN ('aggressive_baseliner', 'defensive_baseliner',
    'counterpuncher', 'all_court', 'serve_and_volley', 'big_server')),
  min_elo double precision CHECK (min_elo > 0 AND min_elo < 'Infinity'::double precision),
  max_elo double precision CHECK (max_elo > 0 AND max_elo < 'Infinity'::double precision),
  min_utr numeric(4,2) CHECK (min_utr BETWEEN 1.00 AND 16.50),
  max_utr numeric(4,2) CHECK (max_utr BETWEEN 1.00 AND 16.50),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (min_elo IS NULL OR max_elo IS NULL OR max_elo >= min_elo),
  CHECK (min_utr IS NULL OR max_utr IS NULL OR max_utr >= min_utr),
  FOREIGN KEY (park_id, court_id) REFERENCES app.public_park_courts(park_id, id) ON DELETE CASCADE
);

CREATE INDEX public_court_sessions_park_time_idx
  ON app.public_court_sessions (park_id, starts_at) WHERE status IN ('open', 'full');
CREATE INDEX public_court_sessions_matchmaking_idx
  ON app.public_court_sessions (status, starts_at, preferred_playstyle, min_elo, max_elo, min_utr, max_utr)
  WHERE status = 'open';

ALTER TABLE app.public_court_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.public_court_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY public_court_sessions_owner ON app.public_court_sessions
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, DELETE ON app.public_court_sessions TO courtside_app;
GRANT SELECT ON app.public_court_sessions TO courtside_service;
GRANT INSERT (id, park_id, court_id, host_id, title, starts_at, ends_at, max_players, status,
  preferred_playstyle, min_elo, max_elo, min_utr, max_utr),
  UPDATE (park_id, court_id, title, starts_at, ends_at, max_players, status,
    preferred_playstyle, min_elo, max_elo, min_utr, max_utr)
  ON app.public_court_sessions TO courtside_app, courtside_service;

CREATE POLICY public_court_sessions_read ON app.public_court_sessions
  FOR SELECT TO courtside_app USING (
    host_id = app.current_user_id() OR (
      app.current_user_id() IS NOT NULL AND status IN ('open', 'full') AND ends_at > now()
      AND app_private.is_adult(host_id) AND NOT app_private.is_blocked(host_id)
      AND EXISTS (SELECT FROM app.public_parks p WHERE p.id = public_court_sessions.park_id
        AND p.is_active AND p.rollout_status = 'active')
      AND (court_id IS NULL OR EXISTS (SELECT FROM app.public_park_courts c
        WHERE c.id = public_court_sessions.court_id AND c.is_active))
    )
  );
CREATE POLICY public_court_sessions_insert_own ON app.public_court_sessions
  FOR INSERT TO courtside_app WITH CHECK (
    host_id = app.current_user_id() AND app_private.is_adult(host_id)
    AND EXISTS (SELECT FROM app.user_roles r WHERE r.user_id = public_court_sessions.host_id AND r.role = 'player')
    AND EXISTS (SELECT FROM app.public_parks p WHERE p.id = public_court_sessions.park_id
      AND p.is_active AND p.rollout_status = 'active')
    AND (court_id IS NULL OR EXISTS (SELECT FROM app.public_park_courts c
      WHERE c.id = public_court_sessions.court_id AND c.is_active))
  );
CREATE POLICY public_court_sessions_update_own ON app.public_court_sessions
  FOR UPDATE TO courtside_app USING (host_id = app.current_user_id())
  WITH CHECK (
    host_id = app.current_user_id() AND app_private.is_adult(host_id)
    AND EXISTS (SELECT FROM app.public_parks p WHERE p.id = public_court_sessions.park_id
      AND p.is_active AND p.rollout_status = 'active')
    AND (court_id IS NULL OR EXISTS (SELECT FROM app.public_park_courts c
      WHERE c.id = public_court_sessions.court_id AND c.is_active))
  );
CREATE POLICY public_court_sessions_delete_own ON app.public_court_sessions
  FOR DELETE TO courtside_app USING (host_id = app.current_user_id());
CREATE POLICY public_court_sessions_service_read ON app.public_court_sessions
  FOR SELECT TO courtside_service USING (true);
CREATE POLICY public_court_sessions_service_insert ON app.public_court_sessions
  FOR INSERT TO courtside_service WITH CHECK (true);
CREATE POLICY public_court_sessions_service_update ON app.public_court_sessions
  FOR UPDATE TO courtside_service USING (true) WITH CHECK (true);

CREATE TABLE app.public_court_participants (
  session_id uuid NOT NULL REFERENCES app.public_court_sessions(id) ON DELETE CASCADE,
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, player_id)
);

CREATE INDEX public_court_participants_player_idx ON app.public_court_participants (player_id, joined_at DESC);

ALTER TABLE app.public_court_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.public_court_participants FORCE ROW LEVEL SECURITY;
CREATE POLICY public_court_participants_owner ON app.public_court_participants
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, DELETE ON app.public_court_participants TO courtside_app;
CREATE POLICY public_court_participants_read ON app.public_court_participants
  FOR SELECT TO courtside_app USING (
    player_id = app.current_user_id() OR (
      app.current_user_id() IS NOT NULL AND app_private.is_adult(player_id) AND NOT app_private.is_blocked(player_id)
      AND EXISTS (SELECT FROM app.public_court_sessions s WHERE s.id = public_court_participants.session_id
        AND s.status IN ('open', 'full') AND s.ends_at > now())
    )
  );
CREATE POLICY public_court_participants_insert_own ON app.public_court_participants
  FOR INSERT TO courtside_app WITH CHECK (
    player_id = app.current_user_id() AND app_private.is_adult(player_id)
    AND EXISTS (SELECT FROM app.user_roles r WHERE r.user_id = public_court_participants.player_id AND r.role = 'player')
    AND EXISTS (SELECT FROM app.public_court_sessions s JOIN app.public_parks p ON p.id = s.park_id
      WHERE s.id = public_court_participants.session_id AND s.status = 'open' AND s.ends_at > now()
        AND app_private.is_adult(s.host_id) AND NOT app_private.is_blocked(s.host_id)
        AND p.is_active AND p.rollout_status = 'active'
        AND (s.court_id IS NULL OR EXISTS (SELECT FROM app.public_park_courts c WHERE c.id = s.court_id AND c.is_active)))
  );
CREATE POLICY public_court_participants_delete_own ON app.public_court_participants
  FOR DELETE TO courtside_app USING (player_id = app.current_user_id());
GRANT SELECT, INSERT ON app.public_court_participants TO courtside_service;
CREATE POLICY public_court_participants_service_read ON app.public_court_participants
  FOR SELECT TO courtside_service USING (true);
CREATE POLICY public_court_participants_service_insert ON app.public_court_participants
  FOR INSERT TO courtside_service WITH CHECK (true);

CREATE FUNCTION app_private.normalize_public_court_session_status() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF NEW.status IN ('open', 'full') THEN
    NEW.status := CASE WHEN NEW.participant_count = NEW.max_players THEN 'full' ELSE 'open' END;
  END IF;
  RETURN NEW;
END;
$$;

-- Updating the same parent row for every join and leave serializes occupancy even
-- when joins do not fill the session, or when a transaction uses a fixed snapshot.
CREATE FUNCTION app_private.sync_public_court_session_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE app.public_court_sessions SET participant_count = participant_count + 1
    WHERE id = NEW.session_id AND status = 'open' AND ends_at > clock_timestamp()
      AND participant_count < max_players;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Public court session is full or closed' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    UPDATE app.public_court_sessions SET participant_count = participant_count - 1
    WHERE id = OLD.session_id;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION app_private.normalize_public_court_session_status(),
  app_private.sync_public_court_session_status() FROM PUBLIC;

CREATE TRIGGER public_court_sessions_normalize_status BEFORE INSERT OR UPDATE ON app.public_court_sessions
  FOR EACH ROW EXECUTE FUNCTION app_private.normalize_public_court_session_status();
CREATE TRIGGER public_court_sessions_set_updated_at BEFORE UPDATE ON app.public_court_sessions
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER public_court_participants_sync_status AFTER INSERT OR DELETE ON app.public_court_participants
  FOR EACH ROW EXECUTE FUNCTION app_private.sync_public_court_session_status();

CREATE VIEW app.public_court_matchmaking WITH (security_invoker = true) AS
  SELECT s.id AS session_id, s.park_id, p.city_slug, p.state, p.rollout_status, p.neighborhood,
    coalesce(c.surface, p.surface) AS surface, coalesce(c.venue_type, p.venue_type) AS venue_type,
    coalesce(c.has_lights, p.has_lights) AS has_lights, s.host_id, s.starts_at, s.ends_at, s.max_players,
    s.max_players - s.participant_count AS spots_remaining, s.preferred_playstyle, s.min_elo, s.max_elo,
    s.min_utr, s.max_utr
  FROM app.public_court_sessions s
  JOIN app.public_parks p ON p.id = s.park_id
  LEFT JOIN app.public_park_courts c ON c.id = s.court_id AND c.park_id = s.park_id AND c.is_active
  WHERE s.status = 'open' AND s.ends_at > now() AND p.is_active AND p.rollout_status = 'active'
    AND (s.court_id IS NULL OR c.id IS NOT NULL);

GRANT SELECT ON app.public_court_matchmaking TO courtside_app, courtside_service;

COMMIT;
