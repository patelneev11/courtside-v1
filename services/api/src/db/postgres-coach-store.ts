import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import {
  MAX_UPLOAD_GRANT_TTL_MS, SANDBOX_UPLOAD_ORIGIN, type AdmissionTerms, type ClipUploadRequest,
} from "@courtside/ai-coach";
import { ApiError } from "../schemas/auth.js";
import { entityId } from "../schemas/book.js";
import { admitClipJob, expireClipJobs } from "./postgres-coach-jobs.js";
import { phaseAsUser, phaseTransaction } from "./postgres-phase-transaction.js";
import { serviceConnection } from "./service-transaction.js";

type Job = {
  id: string; clip_id: string; status: string; admitted_at: Date; deadline_at: Date;
  finished_at: Date | null; failure_code: string | null;
};
type Clip = {
  id: string; status: string; size_bytes: string; duration_ms: number | null;
  expires_at: Date | null; revoked_at: Date | null; policy_version: string | null;
};

const pendingGrant = `c.id = $1 AND c.storage_key = $2 AND c.status = 'uploading'
  AND c.expires_at > clock_timestamp()
  AND v.id = c.consent_id AND v.revoked_at IS NULL AND v.policy_version = $3
  AND EXISTS (SELECT 1 FROM app.consent_records h WHERE h.user_id = c.user_id
    AND h.purpose = 'ai_coach_health_data' AND h.policy_version = $3 AND h.revoked_at IS NULL)`;

export class PostgresCoachStore {
  constructor(
    private readonly appPool: Pool,
    private readonly servicePool: Pool,
    readonly policyVersion = "v1",
    private readonly uploadBaseUrl = `${SANDBOX_UPLOAD_ORIGIN}/clips`,
  ) {}

  private get scopedPolicy() { return `ai-coach-clip:${this.policyVersion}`; }
  private get service() { return serviceConnection(this.servicePool); }

  async lock(owner: string) {
    await this.service.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`phase-coach:${owner}`]);
  }

  async requireConsent(owner: string) {
    const grant = await phaseAsUser(this.appPool, owner, async (db) => (await db.query<{ id: string }>(
      `SELECT v.id FROM app.consent_records v JOIN app.consent_records h ON h.user_id = v.user_id
        AND h.purpose = 'ai_coach_health_data' AND h.policy_version = v.policy_version AND h.revoked_at IS NULL
        WHERE v.user_id = $1 AND v.purpose = 'video_analysis' AND v.policy_version = $2 AND v.revoked_at IS NULL
          AND app.current_user_is_screened_adult()`, [owner, this.scopedPolicy],
    )).rows[0]);
    if (!grant) throw new ApiError("CONSENT_REQUIRED");
    return grant.id;
  }

  /** A grant key is consumed once per user: replaying it cannot restore a revoked grant. */
  grant(owner: string, key: string) {
    return phaseAsUser(this.appPool, owner, async (db) => {
      const consumed = await db.query(
        "SELECT 1 FROM app.consent_records WHERE user_id = $1 AND consumed_grant_key = $2", [owner, key],
      );
      if (consumed.rows.length) return;
      await db.query(`UPDATE app.consent_records SET revoked_at = clock_timestamp()
        WHERE user_id = $1 AND purpose IN ('video_analysis', 'ai_coach_health_data') AND revoked_at IS NULL
          AND policy_version <> $2`, [owner, this.scopedPolicy]);
      await db.query(`INSERT INTO app.consent_records (user_id, purpose, policy_version, consumed_grant_key)
        VALUES ($1, 'video_analysis', $2, $3), ($1, 'ai_coach_health_data', $2, $3) ON CONFLICT DO NOTHING`,
      [owner, this.scopedPolicy, key]);
    });
  }

  admit(owner: string, clip: string, terms: AdmissionTerms, now: number) {
    return admitClipJob(this.servicePool, owner, clip, terms, now);
  }

  async expireOverdue(jobId: string, now: number) {
    await expireClipJobs(this.servicePool, now, jobId);
  }

  async revoke(owner: string) {
    await phaseAsUser(this.appPool, owner, async (db) => {
      await db.query(`UPDATE app.consent_records SET revoked_at = clock_timestamp()
        WHERE user_id = $1 AND purpose IN ('video_analysis', 'ai_coach_health_data') AND revoked_at IS NULL
          AND policy_version LIKE 'ai-coach-clip:%'`,
      [owner]);
    });
    await this.service.query(`UPDATE app.ai_coach_jobs j
      SET status = 'failed', failure_code = 'CONSENT_REVOKED', finished_at = clock_timestamp()
      FROM app.clips c JOIN app.consent_records r ON r.id = c.consent_id
      WHERE j.user_id = $1 AND j.clip_id = c.id AND r.policy_version LIKE 'ai-coach-clip:%' AND r.revoked_at IS NOT NULL
        AND j.deleted_at IS NULL AND j.status IN ('queued', 'running')`, [owner]);
  }

  async upload(owner: string, consent: string, input: ClipUploadRequest) {
    const token = randomUUID();
    const { rows: [row] } = await this.service.query<{ id: string; expires_at: Date }>(
      `INSERT INTO app.clips (user_id, consent_id, storage_key, content_type, size_bytes, expires_at)
        SELECT $1, id, $3, $4, $5, clock_timestamp() + $6 * interval '1 millisecond'
        FROM app.consent_records WHERE id = $2 AND user_id = $1 AND revoked_at IS NULL
        RETURNING id, expires_at`, [owner, consent, token, input.contentType, input.sizeBytes, MAX_UPLOAD_GRANT_TTL_MS],
    );
    if (!row) throw new ApiError("CONSENT_REQUIRED");
    return {
      id: row.id, uploadUrl: `${this.uploadBaseUrl}/${row.id}?grant=${token}`,
      contentType: input.contentType, expiresAt: row.expires_at.toISOString(),
    };
  }

  private grantParams(grantUrl: string) {
    const url = URL.parse(grantUrl);
    const clipId = entityId.safeParse(url?.pathname.split("/").at(-1));
    const token = url?.searchParams.get("grant");
    return clipId.success && token ? [clipId.data, token, this.scopedPolicy] : undefined;
  }

  async hasPendingUpload(grantUrl: string) {
    const params = this.grantParams(grantUrl);
    if (!params) return false;
    const { rowCount } = await this.service.query(
      `SELECT 1 FROM app.clips c JOIN app.consent_records v ON v.id = c.consent_id WHERE ${pendingGrant}`, params,
    );
    return Boolean(rowCount);
  }

  async completeVideoUpload(
    grantUrl: string, measured: { sizeBytes: number; durationMs: number; contentType: string },
    persist: () => Promise<void>, remove: () => Promise<unknown>,
  ) {
    const params = this.grantParams(grantUrl);
    if (!params) throw new ApiError("CLIP_UPLOAD_NOT_FOUND");
    await phaseTransaction(this.servicePool, async (db) => {
      const { rows: [pending] } = await db.query<{ size_bytes: string; content_type: string }>(
        `SELECT c.size_bytes, c.content_type FROM app.clips c JOIN app.consent_records v ON v.id = c.consent_id
          WHERE ${pendingGrant} FOR UPDATE OF c`, params,
      );
      if (!pending) throw new ApiError("CLIP_UPLOAD_NOT_FOUND");
      if (Number(pending.size_bytes) !== measured.sizeBytes || pending.content_type !== measured.contentType) {
        throw new ApiError("VALIDATION_ERROR");
      }
      await persist();
      try {
        await db.query("SAVEPOINT complete_clip_upload");
        let completionColumn = ", upload_completed_at = clock_timestamp()";
        const complete = () => db.query(
          `UPDATE app.clips c SET status = 'ready', duration_ms = $4, size_bytes = $5, expires_at = NULL${completionColumn}
            FROM app.consent_records v WHERE ${pendingGrant}`, [...params, measured.durationMs, measured.sizeBytes],
        );
        let result;
        try {
          result = await complete();
        } catch (error) {
          if (!(error instanceof Error) || !("code" in error) || error.code !== "42703") throw error;
          await db.query("ROLLBACK TO SAVEPOINT complete_clip_upload");
          completionColumn = "";
          result = await complete();
        }
        if (!result.rowCount) throw new ApiError("CLIP_UPLOAD_NOT_FOUND");
      } catch (error) {
        await remove();
        throw error;
      }
    });
  }

  async ownedClip(owner: string, clip: string, consent: string) {
    const { rows: [row] } = await this.service.query<Clip>(
      `SELECT c.id, c.status, c.size_bytes, c.duration_ms, c.expires_at, r.revoked_at, r.policy_version
        FROM app.clips c LEFT JOIN app.consent_records r ON r.id = c.consent_id
        WHERE c.id = $1 AND c.user_id = $2 AND c.status <> 'deleted' AND c.consent_id = $3`, [clip, owner, consent],
    );
    if (!row) {
      const exists = await phaseAsUser(this.appPool, owner, async (db) => (await db.query(
        "SELECT id FROM app.clips WHERE id = $1 AND user_id = $2", [clip, owner],
      )).rows.length > 0);
      throw new ApiError(exists ? "CONSENT_REQUIRED" : "CLIP_UPLOAD_NOT_FOUND");
    }
    if (row.policy_version !== this.scopedPolicy || row.revoked_at) throw new ApiError("CONSENT_REQUIRED");
    return row;
  }

  async duplicate(clip: string, owner: string) {
    const { rows: [row] } = await this.service.query<{ id: string; deleted_at: Date | null }>(
      "SELECT id, deleted_at FROM app.ai_coach_jobs WHERE clip_id = $1 AND user_id = $2 AND kind = 'clip_analysis'", [clip, owner],
    );
    if (row?.deleted_at) throw new ApiError("CLIP_UPLOAD_CONSUMED");
    return row?.id;
  }

  drop(owner: string, id: string, target: "clip" | "job") {
    return phaseAsUser(this.appPool, owner, async (db) => {
      const sql = target === "clip" ? "SELECT app.delete_clip($1) AS deleted" : "SELECT app.delete_ai_coach_job($1) AS deleted";
      const { rows: [row] } = await db.query<{ deleted: boolean }>(sql, [id]);
      if (!row.deleted) throw new ApiError(target === "clip" ? "CLIP_UPLOAD_NOT_FOUND" : "AI_COACH_JOB_NOT_FOUND");
    });
  }

  job(owner: string, id: string) {
    return phaseAsUser(this.appPool, owner, async (db) => {
      const { rows: [row] } = await db.query<Job>(`SELECT id, clip_id, status, admitted_at, deadline_at, finished_at, failure_code
        FROM app.ai_coach_jobs WHERE id = $1 AND user_id = $2 AND kind = 'clip_analysis'`, [id, owner]);
      if (!row) throw new ApiError("AI_COACH_JOB_NOT_FOUND");
      return row;
    });
  }

  feedback(owner: string, id: string) {
    return phaseAsUser(this.appPool, owner, async (db) => {
      const { rows: [row] } = await db.query<{ summary: string; recommendations: string[]; hud: unknown }>(
        "SELECT summary, recommendations, hud FROM app.clip_analyses WHERE job_id = $1 AND user_id = $2", [id, owner],
      );
      if (!row) throw new ApiError("AI_COACH_FEEDBACK_UNAVAILABLE");
      return row;
    });
  }
}
