BEGIN;

ALTER TABLE app.session_health_metrics
  DROP CONSTRAINT session_health_metrics_provider_check,
  ADD CONSTRAINT session_health_metrics_provider_check
    CHECK (provider IN ('apple_health', 'health_connect', 'manual'));

ALTER TABLE app.consent_records
  DROP CONSTRAINT consent_records_purpose_check,
  ADD CONSTRAINT consent_records_purpose_check
    CHECK (purpose IN ('health_data', 'ai_coach_health_data', 'video_analysis', 'calendar', 'sms')),
  ADD COLUMN consumed_grant_key text CHECK (consumed_grant_key <> '');
CREATE UNIQUE INDEX consent_records_consumed_grant_key_idx
  ON app.consent_records (user_id, purpose, consumed_grant_key) WHERE consumed_grant_key IS NOT NULL;
GRANT INSERT (consumed_grant_key) ON app.consent_records TO courtside_app;

ALTER TABLE app.ai_coach_jobs
  ADD COLUMN next_retry_at timestamptz CHECK (next_retry_at >= admitted_at),
  ADD COLUMN admitted_daily_limit_microusd bigint CHECK (admitted_daily_limit_microusd >= 0),
  ADD COLUMN admitted_monthly_limit_microusd bigint CHECK (admitted_monthly_limit_microusd >= 0),
  ADD CONSTRAINT ai_coach_jobs_admitted_limits_check CHECK (
    (admitted_daily_limit_microusd IS NULL AND admitted_monthly_limit_microusd IS NULL)
    OR (admitted_daily_limit_microusd IS NOT NULL AND admitted_monthly_limit_microusd IS NOT NULL
      AND admitted_monthly_limit_microusd >= admitted_daily_limit_microusd)
  );
CREATE INDEX ai_coach_jobs_retry_idx
  ON app.ai_coach_jobs (next_retry_at) WHERE status = 'queued' AND next_retry_at IS NOT NULL;
GRANT UPDATE (next_retry_at) ON app.ai_coach_jobs TO courtside_service;

CREATE TABLE app.ai_coach_spend_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid,
  user_id uuid REFERENCES app.users(id) ON DELETE SET NULL,
  attempt smallint NOT NULL CHECK (attempt > 0),
  cost_microusd bigint NOT NULL CHECK (cost_microusd >= 0),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (job_id, user_id) REFERENCES app.ai_coach_jobs(id, user_id) ON DELETE SET NULL,
  UNIQUE (job_id, attempt)
);
CREATE INDEX ai_coach_spend_ledger_user_time_idx ON app.ai_coach_spend_ledger (user_id, recorded_at);
CREATE INDEX ai_coach_spend_ledger_time_idx ON app.ai_coach_spend_ledger (recorded_at);

CREATE FUNCTION app_private.clear_ai_coach_spend_ledger_links() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  NEW.job_id := NULL;
  NEW.user_id := NULL;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION app_private.clear_ai_coach_spend_ledger_links() FROM PUBLIC;

-- The user FK may clear user_id before the composite FK sees the job deletion.
CREATE TRIGGER ai_coach_spend_ledger_clear_links BEFORE UPDATE OF job_id, user_id ON app.ai_coach_spend_ledger
  FOR EACH ROW WHEN ((NEW.job_id IS NULL) <> (NEW.user_id IS NULL))
  EXECUTE FUNCTION app_private.clear_ai_coach_spend_ledger_links();

ALTER TABLE app.ai_coach_spend_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.ai_coach_spend_ledger FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_coach_spend_ledger_owner ON app.ai_coach_spend_ledger FOR ALL TO CURRENT_USER
  USING (true) WITH CHECK (true);
GRANT SELECT, INSERT ON app.ai_coach_spend_ledger TO courtside_service;
CREATE POLICY ai_coach_spend_ledger_service_select ON app.ai_coach_spend_ledger FOR SELECT TO courtside_service
  USING (true);
CREATE POLICY ai_coach_spend_ledger_service_insert ON app.ai_coach_spend_ledger FOR INSERT TO courtside_service
  WITH CHECK (job_id IS NOT NULL AND user_id IS NOT NULL);

CREATE POLICY idempotency_keys_service_release_in_progress ON app.idempotency_keys FOR DELETE TO courtside_service
  USING (completed_at IS NULL);

GRANT SELECT (home_city, home_state) ON app.player_profiles TO courtside_service;

ALTER TABLE app.enrollments DROP CONSTRAINT enrollments_division_id_player_id_key;
CREATE UNIQUE INDEX enrollments_active_division_player_idx ON app.enrollments (division_id, player_id)
  WHERE status IN ('pending', 'confirmed');

COMMIT;
