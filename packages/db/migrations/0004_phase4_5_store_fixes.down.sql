BEGIN;

DROP INDEX app.enrollments_active_division_player_idx;
ALTER TABLE app.enrollments
  ADD CONSTRAINT enrollments_division_id_player_id_key UNIQUE (division_id, player_id);

REVOKE SELECT (home_city, home_state) ON app.player_profiles FROM courtside_service;

DROP POLICY idempotency_keys_service_release_in_progress ON app.idempotency_keys;

DROP TABLE app.ai_coach_spend_ledger;
DROP FUNCTION app_private.clear_ai_coach_spend_ledger_links();
DROP INDEX app.ai_coach_jobs_retry_idx;
ALTER TABLE app.ai_coach_jobs
  DROP COLUMN next_retry_at,
  DROP COLUMN admitted_daily_limit_microusd,
  DROP COLUMN admitted_monthly_limit_microusd;

DROP INDEX app.consent_records_consumed_grant_key_idx;
ALTER TABLE app.consent_records
  DROP COLUMN consumed_grant_key,
  DROP CONSTRAINT consent_records_purpose_check,
  ADD CONSTRAINT consent_records_purpose_check
    CHECK (purpose IN ('health_data', 'video_analysis', 'calendar', 'sms'));

ALTER TABLE app.session_health_metrics
  DROP CONSTRAINT session_health_metrics_provider_check,
  ADD CONSTRAINT session_health_metrics_provider_check
    CHECK (provider IN ('apple_health', 'health_connect'));

COMMIT;
