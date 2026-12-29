BEGIN;

DROP VIEW app.public_court_matchmaking;
DROP TABLE app.public_court_participants, app.public_court_sessions;
DROP FUNCTION app_private.sync_public_court_session_status(), app_private.normalize_public_court_session_status();

DROP VIEW app.public_park_live_status;
DROP TABLE app.public_court_checkins, app.public_park_courts, app.public_parks;

DROP TABLE app.clip_analysis_frames;
ALTER TABLE app.clip_analyses DROP CONSTRAINT clip_analyses_id_clip_user_key;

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
  UPDATE app.clips SET status = 'deleted', storage_key = NULL, purged_at = now() WHERE id = wanted;
END;
$$;

ALTER TABLE app.clips
  DROP COLUMN storage_bucket,
  DROP COLUMN original_filename,
  DROP COLUMN sha256_checksum,
  DROP COLUMN width_px,
  DROP COLUMN height_px,
  DROP COLUMN fps,
  DROP COLUMN frame_count,
  DROP COLUMN codec,
  DROP COLUMN upload_completed_at;

DROP VIEW app.challenge_leaderboard, app.leaderboard_all_time, app.leaderboard_monthly, app.leaderboard_weekly;
DROP POLICY challenge_participants_read_leaderboard ON app.challenge_participants;
DROP TABLE app.leaderboard_point_ledger;

ALTER TABLE app.challenges
  DROP COLUMN description,
  DROP COLUMN badge_label,
  DROP CONSTRAINT challenges_metric_check,
  ADD CONSTRAINT challenges_metric_check CHECK (metric IN ('court_hours', 'sessions', 'skill_score'));

COMMIT;
