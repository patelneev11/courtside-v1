BEGIN;

GRANT SELECT, DELETE, INSERT (user_id, operation, key, request_fingerprint),
  UPDATE (response_status, response_body, completed_at) ON app.idempotency_keys TO courtside_app;
CREATE POLICY idempotency_keys_app_read_own ON app.idempotency_keys FOR SELECT TO courtside_app
  USING (user_id = app.current_user_id()
    AND operation ~ '^phase:POST:/api/v1/public-courts/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/(check-ins|runs)$');
CREATE POLICY idempotency_keys_app_reserve_run_write ON app.idempotency_keys FOR INSERT TO courtside_app
  WITH CHECK (user_id = app.current_user_id() AND completed_at IS NULL
    AND operation ~ '^phase:POST:/api/v1/public-courts/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/(check-ins|runs)$');
CREATE POLICY idempotency_keys_app_complete_run_write ON app.idempotency_keys FOR UPDATE TO courtside_app
  USING (user_id = app.current_user_id() AND completed_at IS NULL
    AND operation ~ '^phase:POST:/api/v1/public-courts/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/(check-ins|runs)$')
  WITH CHECK (user_id = app.current_user_id() AND completed_at IS NOT NULL);
CREATE POLICY idempotency_keys_app_release_run_write ON app.idempotency_keys FOR DELETE TO courtside_app
  USING (user_id = app.current_user_id() AND completed_at IS NULL
    AND operation ~ '^phase:POST:/api/v1/public-courts/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/(check-ins|runs)$');

CREATE FUNCTION app_private.stamp_public_court_receipt_completion() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  NEW.completed_at := clock_timestamp();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION app_private.stamp_public_court_receipt_completion() FROM PUBLIC;
CREATE TRIGGER idempotency_keys_stamp_public_court_completion BEFORE UPDATE OF completed_at ON app.idempotency_keys
  FOR EACH ROW WHEN (OLD.completed_at IS NULL AND NEW.completed_at IS NOT NULL
    AND OLD.operation ~ '^phase:POST:/api/v1/public-courts/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/(check-ins|runs)$')
  EXECUTE FUNCTION app_private.stamp_public_court_receipt_completion();

ALTER TABLE app.challenges
  DROP CONSTRAINT challenges_metric_check,
  ADD CONSTRAINT challenges_metric_check
    CHECK (metric IN ('court_hours', 'sessions', 'skill_score', 'court_time_minutes', 'sessions_count',
      'verified_wins', 'streak_days', 'club_hours')),
  ADD CONSTRAINT challenges_club_hours_requires_club_check CHECK (metric <> 'club_hours' OR club_id IS NOT NULL),
  ADD COLUMN description text,
  ADD COLUMN badge_label text;

CREATE TABLE app.leaderboard_point_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  source_type text NOT NULL
    CHECK (source_type IN ('match_win', 'match_played', 'session_logged', 'challenge_completed', 'gauntlet_win')),
  source_id uuid NOT NULL,
  points integer NOT NULL CHECK (points BETWEEN 1 AND CASE source_type
    WHEN 'match_win' THEN 100 WHEN 'match_played' THEN 50 WHEN 'session_logged' THEN 50
    WHEN 'challenge_completed' THEN 250 WHEN 'gauntlet_win' THEN 150 END),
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
  FOR SELECT TO courtside_app USING (player_id = app.current_user_id());

GRANT SELECT, INSERT ON app.leaderboard_point_ledger TO courtside_service;
CREATE POLICY leaderboard_point_ledger_service_read ON app.leaderboard_point_ledger
  FOR SELECT TO courtside_service USING (true);
CREATE POLICY leaderboard_point_ledger_service_insert ON app.leaderboard_point_ledger
  FOR INSERT TO courtside_service WITH CHECK (true);

-- Account erasure removes awards; removing a club clears only the club reference.
CREATE FUNCTION app_private.validate_leaderboard_source() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  event_at timestamptz;
BEGIN
  CASE NEW.source_type
    WHEN 'session_logged' THEN
      SELECT ends_at INTO event_at FROM app.session_logs
      WHERE id = NEW.source_id AND player_id = NEW.player_id AND NOT is_flagged;
    WHEN 'challenge_completed' THEN
      SELECT cp.completed_at INTO event_at FROM app.challenge_participants cp
      JOIN app.challenges c ON c.id = cp.challenge_id
      WHERE cp.challenge_id = NEW.source_id AND cp.player_id = NEW.player_id AND c.is_published
        AND cp.progress >= c.target;
    WHEN 'match_win', 'match_played', 'gauntlet_win' THEN
      SELECT confirmed_at INTO event_at FROM app.matches
      WHERE id = NEW.source_id AND status = 'confirmed'
        AND NEW.player_id IN (player_a_id, player_b_id, partner_a_id, partner_b_id)
        AND (NEW.source_type = 'match_played' OR NEW.player_id = winner_id
          OR (NEW.player_id = partner_a_id AND winner_id = player_a_id)
          OR (NEW.player_id = partner_b_id AND winner_id = player_b_id))
        AND (NEW.source_type <> 'gauntlet_win' OR source = 'gauntlet');
    ELSE NULL;
  END CASE;
  IF event_at IS NULL OR event_at > clock_timestamp() THEN
    RAISE EXCEPTION 'Leaderboard award requires a completed source event for this player'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.occurred_at := event_at;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION app_private.validate_leaderboard_source() FROM PUBLIC;
CREATE TRIGGER leaderboard_point_ledger_validate_source BEFORE INSERT ON app.leaderboard_point_ledger
  FOR EACH ROW EXECUTE FUNCTION app_private.validate_leaderboard_source();

ALTER TABLE app.challenge_participants
  ADD COLUMN achieved_at timestamptz,
  ADD COLUMN verified_activity_count integer NOT NULL DEFAULT 0 CHECK (verified_activity_count >= 0);

CREATE POLICY challenge_participants_read_leaderboard ON app.challenge_participants
  FOR SELECT TO courtside_app USING (
    app.current_user_id() IS NOT NULL AND app_private.is_adult(player_id)
    AND app_private.is_on_leaderboards(player_id) AND NOT app_private.is_blocked(player_id)
    AND EXISTS (
      SELECT FROM app.challenges c WHERE c.id = challenge_participants.challenge_id AND c.is_published
    )
  );

CREATE FUNCTION app_private.leaderboard_aggregate(window_start timestamptz) RETURNS TABLE (
  player_id uuid, total_points bigint, activity_count bigint, last_activity_at timestamptz, rank bigint
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT player_id, sum(points), count(*), max(occurred_at),
    dense_rank() OVER (ORDER BY sum(points) DESC, max(occurred_at) ASC)
  FROM app.leaderboard_point_ledger
  WHERE (window_start IS NULL OR occurred_at >= window_start) AND occurred_at <= now()
    AND (app.current_user_id() IS NOT NULL OR pg_has_role(
      coalesce(nullif(current_setting('role'), 'none'), session_user::text), 'courtside_service', 'USAGE'))
    AND app_private.is_adult(player_id) AND app_private.is_on_leaderboards(player_id)
    AND NOT app_private.is_blocked(player_id)
  GROUP BY player_id;
$$;
REVOKE ALL ON FUNCTION app_private.leaderboard_aggregate(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.leaderboard_aggregate(timestamptz) TO courtside_app, courtside_service;

CREATE VIEW app.leaderboard_weekly WITH (security_invoker = true) AS
  SELECT * FROM app_private.leaderboard_aggregate(date_trunc('week', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC');

CREATE VIEW app.leaderboard_monthly WITH (security_invoker = true) AS
  SELECT * FROM app_private.leaderboard_aggregate(date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC');

CREATE VIEW app.leaderboard_all_time WITH (security_invoker = true) AS
  SELECT * FROM app_private.leaderboard_aggregate(NULL);

GRANT EXECUTE ON FUNCTION app_private.is_blocked(uuid) TO courtside_service;
CREATE VIEW app.challenge_leaderboard WITH (security_invoker = true) AS
  SELECT cp.challenge_id, c.title, c.metric, c.target, c.cadence, cp.player_id, cp.progress, cp.completed_at,
    dense_rank() OVER (PARTITION BY cp.challenge_id
      ORDER BY cp.progress DESC, coalesce(cp.achieved_at, cp.completed_at, cp.updated_at) ASC,
        cp.verified_activity_count DESC, cp.player_id ASC) AS rank
  FROM app.challenge_participants cp
  JOIN app.challenges c ON c.id = cp.challenge_id
  WHERE c.is_published AND cp.progress > 0 AND app_private.is_adult(cp.player_id)
    AND app_private.is_on_leaderboards(cp.player_id) AND NOT app_private.is_blocked(cp.player_id);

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

REVOKE SELECT ON app.clips FROM courtside_service;
GRANT SELECT (id, user_id, consent_id, status,
  expires_at, deleted_at, purged_at, created_at, updated_at) ON app.clips TO courtside_service;

CREATE FUNCTION app.clip_upload_metadata(wanted uuid) RETURNS TABLE (
  id uuid, user_id uuid, consent_id uuid, storage_bucket text, storage_key text, original_filename text,
  sha256_checksum text, content_type text, size_bytes bigint, duration_ms integer, width_px integer,
  height_px integer, fps numeric, frame_count integer, codec text, status text, expires_at timestamptz,
  upload_completed_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT c.id, c.user_id, c.consent_id, c.storage_bucket, c.storage_key, c.original_filename,
    c.sha256_checksum, c.content_type, c.size_bytes, c.duration_ms, c.width_px, c.height_px,
    c.fps, c.frame_count, c.codec, c.status, c.expires_at, c.upload_completed_at
  FROM app.clips c JOIN app.consent_records r ON r.id = c.consent_id
  WHERE c.id = wanted AND c.status <> 'deleted' AND c.deleted_at IS NULL AND c.purged_at IS NULL
    AND (c.expires_at IS NULL OR c.expires_at > now()) AND r.revoked_at IS NULL
    AND r.user_id = c.user_id AND r.purpose = 'video_analysis'
    AND app_private.has_consent(c.user_id, 'video_analysis');
$$;
REVOKE ALL ON FUNCTION app.clip_upload_metadata(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.clip_upload_metadata(uuid) TO courtside_service;
COMMENT ON FUNCTION app.clip_upload_metadata(uuid) IS
  'Service upload and pre-admission lookup for a clip with its original active video consent. Workers must use app.clip_processing_metadata(job_id).';

CREATE FUNCTION app.clip_processing_metadata(wanted_job uuid) RETURNS TABLE (
  id uuid, user_id uuid, consent_id uuid, storage_bucket text, storage_key text, original_filename text,
  sha256_checksum text, content_type text, size_bytes bigint, duration_ms integer, width_px integer,
  height_px integer, fps numeric, frame_count integer, codec text, status text, expires_at timestamptz,
  upload_completed_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT m.*
  FROM app.ai_coach_jobs j CROSS JOIN LATERAL app.clip_upload_metadata(j.clip_id) m
  WHERE j.id = wanted_job AND j.kind = 'clip_analysis' AND j.user_id = m.user_id
    AND j.status IN ('queued', 'running') AND j.deadline_at > now()
    AND j.deleted_at IS NULL AND j.purged_at IS NULL AND m.status = 'ready';
$$;
REVOKE ALL ON FUNCTION app.clip_processing_metadata(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.clip_processing_metadata(uuid) TO courtside_service;
COMMENT ON FUNCTION app.clip_processing_metadata(uuid) IS
  'Worker metadata for a live clip-analysis job. Job settlement must not depend on this lookup.';

CREATE FUNCTION app.clip_purge_target(wanted uuid)
RETURNS TABLE (id uuid, storage_bucket text, storage_key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT c.id, c.storage_bucket, c.storage_key
  FROM app.clips c
  WHERE c.id = wanted AND c.purged_at IS NULL AND (c.status = 'deleted' OR c.expires_at <= now());
$$;
REVOKE ALL ON FUNCTION app.clip_purge_target(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.clip_purge_target(uuid) TO courtside_service;
COMMENT ON FUNCTION app.clip_purge_target(uuid) IS
  'Storage location for a deleted or expired clip. Remove the object before calling app.purge_clip(id).';

CREATE FUNCTION app_private.block_purged_clip_metadata_writes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF (
    OLD.purged_at IS NOT NULL AND (
      (NEW.storage_key, NEW.content_type, NEW.size_bytes, NEW.duration_ms, NEW.expires_at, NEW.purged_at)
      IS DISTINCT FROM
      (OLD.storage_key, OLD.content_type, OLD.size_bytes, OLD.duration_ms, OLD.expires_at, OLD.purged_at)
    )
  ) OR (
    (OLD.purged_at IS NOT NULL OR NOT EXISTS (SELECT FROM app.clip_upload_metadata(OLD.id)))
    AND EXISTS (
      SELECT FROM jsonb_each(to_jsonb(NEW)) j
      WHERE j.key IN ('storage_bucket', 'original_filename', 'sha256_checksum', 'width_px', 'height_px',
        'fps', 'frame_count', 'codec', 'upload_completed_at')
        AND (OLD.purged_at IS NOT NULL OR j.value <> 'null'::jsonb)
        AND j.value IS DISTINCT FROM to_jsonb(OLD) -> j.key
    )
  ) THEN
    RAISE EXCEPTION 'Video metadata is not writable for this clip' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER clips_block_purged_metadata BEFORE UPDATE ON app.clips
  FOR EACH ROW EXECUTE FUNCTION app_private.block_purged_clip_metadata_writes();

CREATE OR REPLACE FUNCTION app.purge_clip(wanted uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM FROM app.clips WHERE id = wanted AND (status = 'deleted' OR expires_at <= now()) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only deleted or expired clips can be purged' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT FROM app.clips WHERE id = wanted AND purged_at IS NOT NULL) THEN
    RETURN;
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
  stroke_phase text CHECK (stroke_phase IN ('ready', 'unit_turn', 'trophy', 'backswing', 'forward_swing',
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
  FOR SELECT TO courtside_service USING (
    app_private.has_consent(user_id, 'video_analysis') AND app_private.is_clip_usable(clip_id)
    AND EXISTS (SELECT FROM app.clip_analyses a WHERE a.id = clip_analysis_frames.analysis_id
      AND app_private.is_job_feedback_visible(a.job_id))
  );
CREATE POLICY clip_analysis_frames_service_insert ON app.clip_analysis_frames
  FOR INSERT TO courtside_service WITH CHECK (true);
CREATE POLICY clip_analysis_frames_service_consent ON app.clip_analysis_frames
  AS RESTRICTIVE FOR INSERT TO courtside_service
  WITH CHECK (
    app_private.has_consent(user_id, 'video_analysis') AND app_private.is_clip_usable(clip_id)
    AND EXISTS (SELECT FROM app.clip_analyses a WHERE a.id = clip_analysis_frames.analysis_id
      AND app_private.is_job_feedback_visible(a.job_id))
  );

CREATE FUNCTION app_private.lock_clip_frame_job() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM FROM app.clip_analyses a JOIN app.ai_coach_jobs j ON j.id = a.job_id
  WHERE a.id = NEW.analysis_id AND j.deleted_at IS NULL AND j.purged_at IS NULL
  FOR SHARE OF j;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The clip analysis job is unavailable' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION app_private.lock_clip_frame_job() FROM PUBLIC;
CREATE TRIGGER clip_analysis_frames_live_job BEFORE INSERT ON app.clip_analysis_frames
  FOR EACH ROW EXECUTE FUNCTION app_private.lock_clip_frame_job();

CREATE TABLE app.public_court_cities (
  slug text PRIMARY KEY CHECK (char_length(slug) <= 100 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  state text NOT NULL CHECK (state ~ '^[A-Z]{2}$'),
  timezone text NOT NULL,
  rollout_status text NOT NULL CHECK (rollout_status IN ('active', 'coming_soon', 'planned')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app.public_court_cities ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.public_court_cities FORCE ROW LEVEL SECURITY;
CREATE POLICY public_court_cities_owner ON app.public_court_cities
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
GRANT SELECT ON app.public_court_cities TO courtside_app;
CREATE POLICY public_court_cities_read ON app.public_court_cities
  FOR SELECT TO courtside_app USING (is_active);
GRANT SELECT, INSERT, UPDATE ON app.public_court_cities TO courtside_service;
CREATE POLICY public_court_cities_service ON app.public_court_cities
  FOR ALL TO courtside_service USING (true) WITH CHECK (true);
CREATE TRIGGER public_court_cities_set_updated_at BEFORE UPDATE ON app.public_court_cities
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

CREATE TABLE app.public_parks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  neighborhood text CHECK (char_length(neighborhood) BETWEEN 1 AND 120),
  city_slug text NOT NULL DEFAULT 'chicago' REFERENCES app.public_court_cities(slug),
  address text,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  court_count integer NOT NULL CHECK (court_count > 0),
  surface text CHECK (surface IN ('hard', 'clay', 'grass', 'synthetic', 'mixed', 'other')),
  venue_type text CHECK (venue_type IN ('outdoor', 'indoor', 'mixed')),
  has_lights boolean,
  lights_off_local_time time CHECK (lights_off_local_time < time '24:00'
    AND extract(second FROM lights_off_local_time) = 0),
  access text CHECK (access IN ('free_walk_up', 'permit_required', 'reservation_required')),
  amenities jsonb NOT NULL DEFAULT '{"restrooms":null,"water":null,"practiceWall":null,"parking":null}'
    CHECK (jsonb_typeof(amenities) = 'object'),
  max_group_run_players smallint CHECK (max_group_run_players BETWEEN 2 AND 32),
  source_url text NOT NULL CHECK (source_url ~ '^https://'),
  verified_at timestamptz NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX public_parks_city_neighborhood_idx ON app.public_parks (city_slug, neighborhood) WHERE is_active;
CREATE INDEX public_parks_coords_idx ON app.public_parks (latitude, longitude) WHERE is_active;

ALTER TABLE app.public_parks ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.public_parks FORCE ROW LEVEL SECURITY;
CREATE POLICY public_parks_owner ON app.public_parks
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT ON app.public_parks TO courtside_app;
CREATE POLICY public_parks_read_active ON app.public_parks
  FOR SELECT TO courtside_app USING (is_active AND EXISTS (
    SELECT FROM app.public_court_cities c WHERE c.slug = public_parks.city_slug
      AND c.is_active AND c.rollout_status = 'active'
  ));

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
  surface text NOT NULL CHECK (surface IN ('hard', 'clay', 'grass', 'synthetic', 'mixed', 'other')),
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
  open_courts_estimate integer NOT NULL CHECK (open_courts_estimate BETWEEN 0 AND 100),
  wait_minutes integer NOT NULL CHECK (wait_minutes BETWEEN 0 AND 240),
  surface_condition text NOT NULL DEFAULT 'dry'
    CHECK (surface_condition IN ('dry', 'damp', 'wet', 'unplayable')),
  court_issues text[] NOT NULL DEFAULT '{}' CHECK (
    court_issues <@ ARRAY['cracked', 'nets_damaged', 'nets_missing', 'lights_out', 'standing_water']
    AND cardinality(court_issues) = (
      ('cracked' = ANY(court_issues))::integer + ('nets_damaged' = ANY(court_issues))::integer
      + ('nets_missing' = ANY(court_issues))::integer + ('lights_out' = ANY(court_issues))::integer
      + ('standing_water' = ANY(court_issues))::integer)
  ),
  crowdedness text NOT NULL CHECK (crowdedness IN ('empty', 'light', 'moderate', 'busy', 'full')),
  notes text CHECK (char_length(notes) BETWEEN 1 AND 160),
  moderation_status text NOT NULL DEFAULT 'active' CHECK (moderation_status IN ('active', 'hidden', 'removed')),
  moderated_at timestamptz,
  moderation_reason text,
  checked_in_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '60 minutes'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > checked_in_at AND expires_at <= checked_in_at + interval '60 minutes'),
  FOREIGN KEY (park_id, court_id) REFERENCES app.public_park_courts(park_id, id) ON DELETE CASCADE
);

CREATE INDEX public_court_checkins_park_recent_idx ON app.public_court_checkins (park_id, checked_in_at DESC);
CREATE INDEX public_court_checkins_park_expires_idx ON app.public_court_checkins (park_id, expires_at DESC);
CREATE INDEX public_court_checkins_player_idx ON app.public_court_checkins (player_id, checked_in_at DESC);

CREATE FUNCTION app_private.stamp_public_court_checkin_ttl() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF pg_has_role(current_user, 'courtside_app', 'USAGE')
    OR pg_has_role(current_user, 'courtside_service', 'USAGE') THEN
    NEW.checked_in_at := now();
    NEW.created_at := NEW.checked_in_at;
    NEW.expires_at := NEW.checked_in_at + interval '60 minutes';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER public_court_checkins_stamp_ttl BEFORE INSERT ON app.public_court_checkins
  FOR EACH ROW EXECUTE FUNCTION app_private.stamp_public_court_checkin_ttl();

ALTER TABLE app.public_court_checkins ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.public_court_checkins FORCE ROW LEVEL SECURITY;
CREATE POLICY public_court_checkins_owner ON app.public_court_checkins
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, DELETE ON app.public_court_checkins TO courtside_app;
GRANT INSERT (id, park_id, court_id, player_id, open_courts_estimate, wait_minutes,
  surface_condition, court_issues, crowdedness, notes) ON app.public_court_checkins TO courtside_app;
CREATE POLICY public_court_checkins_read ON app.public_court_checkins
  FOR SELECT TO courtside_app USING (player_id = app.current_user_id());
CREATE POLICY public_court_checkins_insert_own ON app.public_court_checkins
  FOR INSERT TO courtside_app WITH CHECK (
    player_id = app.current_user_id() AND app_private.is_adult(player_id)
    AND checked_in_at <= now()
    AND EXISTS (SELECT FROM app.user_roles r WHERE r.user_id = public_court_checkins.player_id AND r.role = 'player')
    AND EXISTS (
      SELECT FROM app.public_parks p WHERE p.id = public_court_checkins.park_id
        AND open_courts_estimate <= p.court_count
    ) AND (court_id IS NULL OR EXISTS (
      SELECT FROM app.public_park_courts c WHERE c.id = public_court_checkins.court_id AND c.is_active
    ))
  );
CREATE POLICY public_court_checkins_delete_own ON app.public_court_checkins
  FOR DELETE TO courtside_app USING (player_id = app.current_user_id());

GRANT SELECT, INSERT ON app.public_court_checkins TO courtside_service;
GRANT UPDATE (moderation_status, moderated_at, moderation_reason) ON app.public_court_checkins TO courtside_service;
CREATE POLICY public_court_checkins_service_read ON app.public_court_checkins
  FOR SELECT TO courtside_service USING (true);
CREATE POLICY public_court_checkins_service_insert ON app.public_court_checkins
  FOR INSERT TO courtside_service WITH CHECK (true);
CREATE POLICY public_court_checkins_service_moderate ON app.public_court_checkins
  FOR UPDATE TO courtside_service USING (true) WITH CHECK (true);

CREATE FUNCTION app_private.public_park_live_status() RETURNS TABLE (
  park_id uuid, open_courts integer, wait_minutes integer, surface_condition text, court_issues text[],
  crowdedness text, check_in_count_last_60m bigint, last_check_in_at timestamptz, is_stale boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH eligible AS (
    SELECT DISTINCT ON (c.park_id, c.player_id) c.park_id, c.open_courts_estimate, c.wait_minutes,
      c.surface_condition, c.court_issues, c.crowdedness, c.checked_in_at
    FROM app.public_court_checkins c
    JOIN app.public_parks p ON p.id = c.park_id
    JOIN app.public_court_cities ct ON ct.slug = p.city_slug
    LEFT JOIN app.public_park_courts pc ON pc.park_id = c.park_id AND pc.id = c.court_id
    WHERE c.expires_at > now() AND c.checked_in_at > now() - interval '60 minutes'
      AND c.checked_in_at <= now() AND c.moderation_status = 'active'
      AND p.is_active AND ct.is_active AND ct.rollout_status = 'active'
      AND (c.court_id IS NULL OR pc.is_active) AND app_private.is_adult(c.player_id)
      AND (app.current_user_id() IS NOT NULL OR pg_has_role(
        coalesce(nullif(current_setting('role'), 'none'), session_user::text), 'courtside_service', 'USAGE'))
      AND NOT app_private.is_blocked(c.player_id)
    ORDER BY c.park_id, c.player_id, c.checked_in_at DESC, c.id
  ), issues AS (
    SELECT e.park_id, array_agg(DISTINCT issue ORDER BY issue) AS items
    FROM eligible e CROSS JOIN LATERAL unnest(e.court_issues) issue GROUP BY e.park_id
  )
  SELECT e.park_id, percentile_disc(0.5) WITHIN GROUP (ORDER BY e.open_courts_estimate),
    percentile_disc(0.5) WITHIN GROUP (ORDER BY e.wait_minutes),
    (ARRAY['unplayable', 'wet', 'damp', 'dry'])[
      mode() WITHIN GROUP (ORDER BY array_position(ARRAY['unplayable', 'wet', 'damp', 'dry'], e.surface_condition))],
    coalesce(i.items, '{}'),
    (ARRAY['full', 'busy', 'moderate', 'light', 'empty'])[
      mode() WITHIN GROUP (ORDER BY array_position(ARRAY['full', 'busy', 'moderate', 'light', 'empty'], e.crowdedness))],
    count(*), date_bin(interval '15 minutes', max(e.checked_in_at), '2000-01-01 00:00:00+00'::timestamptz),
    max(e.checked_in_at) <= now() - interval '45 minutes'
  FROM eligible e LEFT JOIN issues i ON i.park_id = e.park_id
  GROUP BY e.park_id, i.items;
$$;

REVOKE ALL ON FUNCTION app_private.public_park_live_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.public_park_live_status() TO courtside_app, courtside_service;
CREATE VIEW app.public_park_live_status WITH (security_invoker = true) AS
  SELECT * FROM app_private.public_park_live_status();

GRANT SELECT ON app.public_park_live_status TO courtside_app, courtside_service;

CREATE TABLE app.public_court_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  park_id uuid NOT NULL REFERENCES app.public_parks(id) ON DELETE CASCADE,
  court_id uuid,
  host_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  title text CHECK (char_length(title) BETWEEN 1 AND 120),
  format text NOT NULL DEFAULT 'singles' CHECK (format IN ('singles', 'doubles', 'group')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at AND ends_at <= starts_at + interval '6 hours'),
  max_players smallint NOT NULL DEFAULT 2 CHECK (max_players BETWEEN 2 AND 32),
  participant_count smallint NOT NULL DEFAULT 0 CHECK (participant_count BETWEEN 0 AND max_players),
  waitlist_count integer NOT NULL DEFAULT 0 CHECK (waitlist_count >= 0),
  waitlist_sequence bigint NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'full', 'cancelled', 'completed')),
  preferred_playstyle text CHECK (preferred_playstyle IN ('aggressive_baseliner', 'defensive_baseliner',
    'counterpuncher', 'all_court', 'serve_and_volley', 'big_server')),
  min_elo double precision CHECK (min_elo BETWEEN 0 AND 4000),
  max_elo double precision CHECK (max_elo BETWEEN 0 AND 4000),
  min_utr numeric(4,2) CHECK (min_utr BETWEEN 1.00 AND 16.50),
  max_utr numeric(4,2) CHECK (max_utr BETWEEN 1.00 AND 16.50),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (min_elo IS NULL OR max_elo IS NULL OR max_elo >= min_elo),
  CHECK (min_utr IS NULL OR max_utr IS NULL OR max_utr >= min_utr),
  CHECK ((format = 'singles' AND max_players = 2) OR (format = 'doubles' AND max_players = 4) OR format = 'group'),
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
GRANT INSERT (id, park_id, court_id, host_id, title, format, starts_at, ends_at, max_players, status,
  preferred_playstyle, min_elo, max_elo, min_utr, max_utr),
  UPDATE (title, starts_at, ends_at, status,
    preferred_playstyle, min_elo, max_elo, min_utr, max_utr)
  ON app.public_court_sessions TO courtside_app, courtside_service;

CREATE POLICY public_court_sessions_insert_own ON app.public_court_sessions
  FOR INSERT TO courtside_app WITH CHECK (
    host_id = app.current_user_id() AND app_private.is_adult(host_id)
    AND EXISTS (SELECT FROM app.user_roles r WHERE r.user_id = public_court_sessions.host_id AND r.role = 'player')
    AND EXISTS (SELECT FROM app.public_parks p WHERE p.id = public_court_sessions.park_id)
    AND (court_id IS NULL OR EXISTS (SELECT FROM app.public_park_courts c
      WHERE c.id = public_court_sessions.court_id AND c.is_active))
  );
CREATE POLICY public_court_sessions_update_own ON app.public_court_sessions
  FOR UPDATE TO courtside_app USING (host_id = app.current_user_id())
  WITH CHECK (host_id = app.current_user_id() AND app_private.is_adult(host_id));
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
  status text NOT NULL DEFAULT 'joined' CHECK (status IN ('joined', 'waitlisted')),
  waitlist_position bigint CHECK (waitlist_position > 0),
  CHECK ((status = 'waitlisted') = (waitlist_position IS NOT NULL)),
  PRIMARY KEY (session_id, player_id)
);

CREATE UNIQUE INDEX public_court_participants_waitlist_idx
  ON app.public_court_participants (session_id, waitlist_position) WHERE status = 'waitlisted';
CREATE INDEX public_court_participants_player_idx ON app.public_court_participants (player_id, joined_at DESC);

CREATE FUNCTION app_private.is_run_blocked(wanted uuid, viewer uuid, include_waitlist boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM app.blocks b WHERE viewer IN (b.blocker_id, b.blocked_id)
      AND EXISTS (
        SELECT FROM app.public_court_sessions s WHERE s.id = wanted
          AND s.host_id IN (b.blocker_id, b.blocked_id) AND s.host_id <> viewer
        UNION ALL
        SELECT FROM app.public_court_participants cp WHERE cp.session_id = wanted
          AND (include_waitlist OR cp.status = 'joined')
          AND cp.player_id IN (b.blocker_id, b.blocked_id) AND cp.player_id <> viewer
      )
  );
$$;
REVOKE ALL ON FUNCTION app_private.is_run_blocked(uuid, uuid, boolean) FROM PUBLIC;

CREATE FUNCTION app_private.is_run_blocked(wanted uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT app_private.is_run_blocked(wanted, app.current_user_id(), false);
$$;
REVOKE ALL ON FUNCTION app_private.is_run_blocked(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.is_run_blocked(uuid) TO courtside_app;

CREATE FUNCTION app_private.is_public_court_session_confirmed_member(wanted uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT FROM app.public_court_sessions s WHERE s.id = wanted
    AND s.host_id = app.current_user_id())
    OR EXISTS (SELECT FROM app.public_court_participants cp WHERE cp.session_id = wanted
      AND cp.player_id = app.current_user_id() AND cp.status = 'joined');
$$;
REVOKE ALL ON FUNCTION app_private.is_public_court_session_confirmed_member(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.is_public_court_session_confirmed_member(uuid) TO courtside_app;

CREATE POLICY public_court_sessions_read ON app.public_court_sessions
  FOR SELECT TO courtside_app USING (
    host_id = app.current_user_id() OR (
      app_private.is_adult(app.current_user_id()) AND app_private.is_adult(host_id)
      AND NOT app_private.is_run_blocked(id)
      AND app_private.is_public_court_session_confirmed_member(id)
    )
  );

CREATE FUNCTION app_private.public_court_runs_discovery() RETURNS TABLE (
  session_id uuid, park_id uuid, format text, status text, max_players smallint, spots_remaining integer,
  preferred_playstyle text, min_elo double precision, max_elo double precision,
  min_utr numeric, max_utr numeric, starts_at timestamptz, is_closed boolean,
  waitlist_count integer, ends_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, s.park_id, s.format, s.status, s.max_players,
    CASE WHEN s.status IN ('open', 'full') AND bucket.ends_at > now() THEN s.max_players - s.participant_count ELSE 0 END,
    s.preferred_playstyle, s.min_elo, s.max_elo, s.min_utr, s.max_utr,
    date_bin(interval '1 hour', s.starts_at, '2000-01-01 00:00:00+00'::timestamptz),
    s.status IN ('cancelled', 'completed') OR bucket.ends_at <= now(),
    s.waitlist_count, bucket.ends_at
  FROM app.public_court_sessions s
  JOIN app.public_parks p ON p.id = s.park_id
  JOIN app.public_court_cities c ON c.slug = p.city_slug
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN date_trunc('hour', s.ends_at AT TIME ZONE 'UTC') = s.ends_at AT TIME ZONE 'UTC' THEN s.ends_at
      ELSE (date_trunc('hour', s.ends_at AT TIME ZONE 'UTC') + interval '1 hour') AT TIME ZONE 'UTC'
    END AS ends_at
  ) bucket
  WHERE p.is_active AND c.is_active AND c.rollout_status = 'active'
    AND (s.court_id IS NULL OR EXISTS (SELECT FROM app.public_park_courts pc
      WHERE pc.park_id = s.park_id AND pc.id = s.court_id AND pc.is_active))
    AND app_private.is_adult(app.current_user_id()) AND app_private.is_adult(s.host_id)
    AND NOT app_private.is_run_blocked(s.id, app.current_user_id(), false);
$$;
REVOKE ALL ON FUNCTION app_private.public_court_runs_discovery() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.public_court_runs_discovery() TO courtside_app;
CREATE VIEW app.public_court_runs_discovery WITH (security_invoker = true) AS
  SELECT * FROM app_private.public_court_runs_discovery();
GRANT SELECT ON app.public_court_runs_discovery TO courtside_app;

ALTER TABLE app.public_court_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.public_court_participants FORCE ROW LEVEL SECURITY;
CREATE POLICY public_court_participants_owner ON app.public_court_participants
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, DELETE ON app.public_court_participants TO courtside_app;
CREATE POLICY public_court_participants_read ON app.public_court_participants
  FOR SELECT TO courtside_app USING (
    player_id = app.current_user_id() OR (
      status = 'joined' AND app_private.is_adult(app.current_user_id()) AND app_private.is_adult(player_id)
      AND app_private.is_public_court_session_confirmed_member(session_id) AND NOT app_private.is_run_blocked(session_id)
      AND NOT app_private.is_blocked(player_id)
    )
  );
CREATE POLICY public_court_participants_insert_own ON app.public_court_participants
  FOR INSERT TO courtside_app WITH CHECK (
    player_id = app.current_user_id() AND app_private.is_adult(player_id)
    AND EXISTS (SELECT FROM app.user_roles r WHERE r.user_id = public_court_participants.player_id AND r.role = 'player')
  );
CREATE POLICY public_court_participants_delete_own ON app.public_court_participants
  FOR DELETE TO courtside_app USING (player_id = app.current_user_id());
GRANT SELECT, INSERT ON app.public_court_participants TO courtside_service;
CREATE POLICY public_court_participants_service_read ON app.public_court_participants
  FOR SELECT TO courtside_service USING (true);
CREATE POLICY public_court_participants_service_insert ON app.public_court_participants
  FOR INSERT TO courtside_service WITH CHECK (true);

CREATE FUNCTION app_private.normalize_public_court_session_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status IN ('cancelled', 'completed') AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'A terminal public court session cannot change status' USING ERRCODE = 'check_violation';
  END IF;
  IF (TG_OP = 'INSERT' OR NEW.host_id IS DISTINCT FROM OLD.host_id)
    AND (NOT app_private.is_adult(NEW.host_id) OR NOT EXISTS (
      SELECT FROM app.user_roles r WHERE r.user_id = NEW.host_id AND r.role = 'player'
    ))
  THEN
    RAISE EXCEPTION 'Public court session host is ineligible' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (TG_OP = 'INSERT' OR NEW.park_id IS DISTINCT FROM OLD.park_id OR NEW.court_id IS DISTINCT FROM OLD.court_id)
    AND NOT EXISTS (
    SELECT FROM app.public_parks p JOIN app.public_court_cities c ON c.slug = p.city_slug
    WHERE p.id = NEW.park_id AND p.is_active AND c.is_active AND c.rollout_status = 'active'
      AND (NEW.format <> 'group' OR NEW.max_players <= p.max_group_run_players)
      AND (NEW.court_id IS NULL OR EXISTS (SELECT FROM app.public_park_courts pc
        WHERE pc.id = NEW.court_id AND pc.park_id = p.id AND pc.is_active))
  ) THEN
    RAISE EXCEPTION 'Public court venue or group capacity is unavailable' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IN ('open', 'full') THEN
    NEW.status := CASE WHEN NEW.participant_count = NEW.max_players THEN 'full' ELSE 'open' END;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION app_private.enforce_public_court_session_capacity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  run app.public_court_sessions%ROWTYPE;
BEGIN
  -- A write serializes admissions even when the new entry only joins the waitlist.
  UPDATE app.public_court_sessions SET waitlist_sequence = waitlist_sequence + 1
  WHERE id = NEW.session_id RETURNING * INTO run;
  IF NOT FOUND OR NOT app_private.is_adult(NEW.player_id) OR NOT app_private.is_adult(run.host_id)
    OR NOT EXISTS (SELECT FROM app.user_roles r WHERE r.user_id = NEW.player_id AND r.role = 'player')
    OR NOT EXISTS (SELECT FROM app.user_roles r WHERE r.user_id = run.host_id AND r.role = 'player')
    OR app_private.is_run_blocked(run.id, NEW.player_id, true)
    OR NOT EXISTS (
      SELECT FROM app.public_parks p JOIN app.public_court_cities c ON c.slug = p.city_slug
      WHERE p.id = run.park_id AND p.is_active AND c.is_active AND c.rollout_status = 'active'
        AND (run.court_id IS NULL OR EXISTS (SELECT FROM app.public_park_courts pc
          WHERE pc.id = run.court_id AND pc.park_id = p.id AND pc.is_active))
    )
  THEN
    RAISE EXCEPTION 'Public court session is unavailable' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF run.status NOT IN ('open', 'full') OR run.ends_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Public court session is closed' USING ERRCODE = 'check_violation';
  END IF;
  IF run.participant_count >= run.max_players OR run.waitlist_count > 0 THEN
    NEW.status := 'waitlisted';
    NEW.waitlist_position := run.waitlist_sequence;
  ELSE
    NEW.status := 'joined';
    NEW.waitlist_position := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION app_private.sync_public_court_session_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  run app.public_court_sessions%ROWTYPE;
  promoted uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE app.public_court_sessions SET
      participant_count = participant_count + (NEW.status = 'joined')::integer,
      waitlist_count = waitlist_count + (NEW.status = 'waitlisted')::integer
    WHERE id = NEW.session_id;
    RETURN NULL;
  END IF;

  UPDATE app.public_court_sessions SET
    participant_count = participant_count - (OLD.status = 'joined')::integer,
    waitlist_count = waitlist_count - (OLD.status = 'waitlisted')::integer
  WHERE id = OLD.session_id RETURNING * INTO run;

  IF FOUND AND OLD.status = 'joined' AND run.status = 'open' AND run.ends_at > clock_timestamp()
    AND app_private.is_adult(run.host_id)
    AND EXISTS (SELECT FROM app.user_roles r WHERE r.user_id = run.host_id AND r.role = 'player')
    AND EXISTS (
      SELECT FROM app.public_parks p JOIN app.public_court_cities c ON c.slug = p.city_slug
      WHERE p.id = run.park_id AND p.is_active AND c.is_active AND c.rollout_status = 'active'
        AND (run.court_id IS NULL OR EXISTS (SELECT FROM app.public_park_courts pc
          WHERE pc.id = run.court_id AND pc.park_id = p.id AND pc.is_active))
    )
  THEN
    SELECT cp.player_id INTO promoted FROM app.public_court_participants cp
    WHERE cp.session_id = run.id AND cp.status = 'waitlisted'
      AND app_private.is_adult(cp.player_id)
      AND EXISTS (SELECT FROM app.user_roles r WHERE r.user_id = cp.player_id AND r.role = 'player')
      AND NOT app_private.is_run_blocked(run.id, cp.player_id, false)
    ORDER BY cp.waitlist_position LIMIT 1 FOR UPDATE;
    IF FOUND THEN
      UPDATE app.public_court_participants SET status = 'joined', waitlist_position = NULL
      WHERE session_id = run.id AND player_id = promoted;
      UPDATE app.public_court_sessions SET participant_count = participant_count + 1,
        waitlist_count = waitlist_count - 1 WHERE id = run.id;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION app_private.join_public_court_host() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.status = 'open' THEN
    INSERT INTO app.public_court_participants (session_id, player_id) VALUES (NEW.id, NEW.host_id);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION app_private.normalize_public_court_session_status(),
  app_private.enforce_public_court_session_capacity(), app_private.sync_public_court_session_status(),
  app_private.join_public_court_host() FROM PUBLIC;

CREATE TRIGGER public_court_sessions_normalize_status BEFORE INSERT OR UPDATE ON app.public_court_sessions
  FOR EACH ROW EXECUTE FUNCTION app_private.normalize_public_court_session_status();
CREATE TRIGGER public_court_sessions_set_updated_at BEFORE UPDATE OF title, status ON app.public_court_sessions
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER public_court_sessions_join_host AFTER INSERT ON app.public_court_sessions
  FOR EACH ROW EXECUTE FUNCTION app_private.join_public_court_host();
CREATE TRIGGER public_court_participants_admit BEFORE INSERT ON app.public_court_participants
  FOR EACH ROW EXECUTE FUNCTION app_private.enforce_public_court_session_capacity();
CREATE TRIGGER public_court_participants_sync_status AFTER INSERT OR DELETE ON app.public_court_participants
  FOR EACH ROW EXECUTE FUNCTION app_private.sync_public_court_session_status();

CREATE TABLE app.public_court_matchmaking_opt_ins (
  player_id uuid PRIMARY KEY REFERENCES app.users(id) ON DELETE CASCADE,
  opted_in boolean NOT NULL DEFAULT false,
  interested_court_ids uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(interested_court_ids) <= 25),
  share_playstyle boolean NOT NULL DEFAULT false,
  share_rating text NOT NULL DEFAULT 'none'
    CHECK (share_rating IN ('none', 'courtside_elo', 'self_reported_utr', 'both')),
  preferred_formats text[] NOT NULL DEFAULT '{}' CHECK (
    preferred_formats <@ ARRAY['singles', 'doubles', 'hitting'] AND cardinality(preferred_formats) =
    ('singles' = ANY(preferred_formats))::integer + ('doubles' = ANY(preferred_formats))::integer
      + ('hitting' = ANY(preferred_formats))::integer
  ),
  playstyle text CHECK (playstyle IN ('aggressive_baseliner', 'defensive_baseliner', 'counterpuncher',
    'all_court', 'serve_and_volley', 'big_server')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX public_court_matchmaking_interests_idx ON app.public_court_matchmaking_opt_ins
  USING gin (interested_court_ids) WHERE opted_in;
ALTER TABLE app.public_court_matchmaking_opt_ins ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.public_court_matchmaking_opt_ins FORCE ROW LEVEL SECURITY;
CREATE POLICY public_court_matchmaking_opt_ins_owner ON app.public_court_matchmaking_opt_ins
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON app.public_court_matchmaking_opt_ins TO courtside_app;
CREATE POLICY public_court_matchmaking_opt_ins_read ON app.public_court_matchmaking_opt_ins
  FOR SELECT TO courtside_app USING (player_id = app.current_user_id());
CREATE POLICY public_court_matchmaking_opt_ins_write ON app.public_court_matchmaking_opt_ins
  FOR ALL TO courtside_app USING (player_id = app.current_user_id())
  WITH CHECK (
    player_id = app.current_user_id() AND app_private.is_adult(player_id)
    AND EXISTS (SELECT FROM app.user_roles r WHERE r.user_id = player_id AND r.role = 'player')
    AND cardinality(interested_court_ids) = (SELECT count(*) FROM app.public_parks p
      WHERE p.id = ANY(interested_court_ids))
  );

CREATE TRIGGER public_court_matchmaking_opt_ins_set_updated_at BEFORE UPDATE ON app.public_court_matchmaking_opt_ins
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

CREATE FUNCTION app_private.public_court_matchmaking() RETURNS TABLE (
  park_id uuid, player_id uuid, display_name text, playstyle text, courtside_rating double precision,
  self_reported_utr numeric, preferred_formats text[]
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT p.id, o.player_id, pp.display_name,
    CASE WHEN o.share_playstyle THEN COALESCE(o.playstyle, (
      SELECT a.playstyle
      FROM app.clip_analyses a
      JOIN app.ai_coach_jobs j ON j.id = a.job_id
      WHERE a.user_id = o.player_id AND a.playstyle IS NOT NULL
        AND app_private.is_clip_usable(a.clip_id) AND app_private.is_job_feedback_visible(a.job_id)
        AND j.kind = 'clip_analysis' AND j.status = 'succeeded' AND j.purged_at IS NULL
      ORDER BY a.created_at DESC, a.id DESC LIMIT 1
    )) END,
    CASE WHEN o.share_rating IN ('courtside_elo', 'both') THEN pp.courtside_rating END,
    CASE WHEN o.share_rating IN ('self_reported_utr', 'both') THEN pp.self_reported_utr END,
    o.preferred_formats
  FROM app.public_court_matchmaking_opt_ins o
  JOIN app.player_profiles pp ON pp.user_id = o.player_id
  JOIN app.public_parks p ON p.id = ANY(o.interested_court_ids)
  JOIN app.public_court_cities c ON c.slug = p.city_slug
  WHERE o.opted_in AND p.is_active AND c.is_active AND c.rollout_status = 'active'
    AND app_private.is_adult(app.current_user_id()) AND app_private.is_adult(o.player_id)
    AND o.player_id <> app.current_user_id() AND NOT app_private.is_blocked(o.player_id)
    AND EXISTS (SELECT FROM app.user_roles r WHERE r.user_id = o.player_id AND r.role = 'player');
$$;
REVOKE ALL ON FUNCTION app_private.public_court_matchmaking() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.public_court_matchmaking() TO courtside_app, courtside_service;
CREATE VIEW app.public_court_matchmaking WITH (security_invoker = true) AS
  SELECT * FROM app_private.public_court_matchmaking();

GRANT SELECT ON app.public_court_matchmaking TO courtside_app, courtside_service;

COMMIT;
