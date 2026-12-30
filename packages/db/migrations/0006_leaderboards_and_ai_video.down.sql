BEGIN;

DROP TRIGGER idempotency_keys_stamp_public_court_completion ON app.idempotency_keys;
DROP FUNCTION app_private.stamp_public_court_receipt_completion();
DROP POLICY idempotency_keys_app_read_own ON app.idempotency_keys;
DROP POLICY idempotency_keys_app_reserve_run_write ON app.idempotency_keys;
DROP POLICY idempotency_keys_app_complete_run_write ON app.idempotency_keys;
DROP POLICY idempotency_keys_app_release_run_write ON app.idempotency_keys;
REVOKE SELECT, DELETE, INSERT (user_id, operation, key, request_fingerprint),
  UPDATE (response_status, response_body, completed_at) ON app.idempotency_keys FROM courtside_app;

DROP VIEW app.public_court_matchmaking;
DROP VIEW app.public_court_runs_discovery;
DROP FUNCTION app_private.public_court_runs_discovery();
DROP TABLE app.public_court_matchmaking_opt_ins;
DROP TABLE app.public_court_participants, app.public_court_sessions;
DROP FUNCTION app_private.sync_public_court_session_status(), app_private.normalize_public_court_session_status(),
  app_private.enforce_public_court_session_capacity(), app_private.join_public_court_host(),
  app_private.is_public_court_session_confirmed_member(uuid), app_private.is_run_blocked(uuid),
  app_private.is_run_blocked(uuid, uuid, boolean), app_private.public_court_matchmaking();

DROP VIEW app.public_park_live_status;
DROP TABLE app.public_court_checkins, app.public_park_courts, app.public_parks, app.public_court_cities;
DROP FUNCTION app_private.public_park_live_status(), app_private.stamp_public_court_checkin_ttl();

DROP TABLE app.clip_analysis_frames;
DROP TRIGGER clips_block_purged_metadata ON app.clips;
DROP FUNCTION app_private.lock_clip_frame_job(), app_private.block_purged_clip_metadata_writes(),
  app.clip_processing_metadata(uuid), app.clip_purge_target(uuid), app.clip_upload_metadata(uuid);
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
REVOKE SELECT (id, user_id, consent_id, status,
  expires_at, deleted_at, purged_at, created_at, updated_at) ON app.clips FROM courtside_service;
GRANT SELECT ON app.clips TO courtside_service;

DROP VIEW app.challenge_leaderboard, app.leaderboard_all_time, app.leaderboard_monthly, app.leaderboard_weekly;
REVOKE EXECUTE ON FUNCTION app_private.is_blocked(uuid) FROM courtside_service;
DROP POLICY challenge_participants_read_leaderboard ON app.challenge_participants;
ALTER TABLE app.challenge_participants DROP COLUMN achieved_at, DROP COLUMN verified_activity_count;
DROP TABLE app.leaderboard_point_ledger;
DROP FUNCTION app_private.leaderboard_aggregate(timestamptz), app_private.validate_leaderboard_source();

UPDATE app.challenge_participants cp SET progress = round(cp.progress / 60.0, 2)
FROM app.challenges c WHERE c.id = cp.challenge_id AND c.metric = 'court_time_minutes';

UPDATE app.challenges SET
  target = CASE WHEN metric = 'court_time_minutes' THEN greatest(round(target / 60.0, 2), 0.01) ELSE target END,
  is_published = CASE WHEN metric IN ('verified_wins', 'streak_days') THEN false ELSE is_published END,
  metric = CASE metric
  WHEN 'court_time_minutes' THEN 'court_hours'
  WHEN 'club_hours' THEN 'court_hours'
  WHEN 'sessions_count' THEN 'sessions'
  WHEN 'verified_wins' THEN 'skill_score'
  WHEN 'streak_days' THEN 'sessions'
END WHERE metric IN ('court_time_minutes', 'club_hours', 'sessions_count', 'verified_wins', 'streak_days');

ALTER TABLE app.challenges
  DROP COLUMN description,
  DROP COLUMN badge_label,
  DROP CONSTRAINT challenges_club_hours_requires_club_check,
  DROP CONSTRAINT challenges_metric_check,
  ADD CONSTRAINT challenges_metric_check CHECK (metric IN ('court_hours', 'sessions', 'skill_score'));

COMMIT;
