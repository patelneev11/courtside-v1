import {
  CLIP_DEADLINE_MS, MAX_ATTEMPTS, MAX_CV_PROVIDER_RESULT_BYTES, MAX_PROVIDER_RESULT_BYTES,
  checkCapacity, reservationMicroUsd,
  type AdmissionTerms, type ClipAnalysisJob, type ClipProvider, type JobOutcome, type JobStore,
  type RejectionReason, type Stroke,
} from "@courtside/ai-coach";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { hud } from "../ai-coach-hud.js";
import { phaseTransaction } from "./postgres-phase-transaction.js";
import { serviceTransaction } from "./service-transaction.js";

type Row = {
  id: string; user_id: string; clip_id: string | null; idempotency_key: string; status: ClipAnalysisJob["status"];
  admitted_at: Date; deadline_at: Date; lease_owner: string | null; lease_expires_at: Date | null;
  next_retry_at: Date | null; attempts: number; reserved_cost_microusd: string; deleted_at: Date | null;
  size_bytes: string | null; duration_ms: number | null; uploaded_at: Date | null;
};

/** The JobStore operations a publisher and worker use. */
export type CoachWorkerStore = Pick<JobStore,
  "pendingOutbox" | "markPublished" | "claim" | "startAttempt" | "settleCall" | "release" | "finish" | "expireOverdue">;

const at = (param: string) => `(to_timestamp(0) + ${param}::bigint * interval '1 millisecond')`;
const unsettledCallTime = (now: string) => `COALESCE(j.next_retry_at, LEAST(${at(now)}, j.deadline_at))`;
const open = (status: string) => status === "queued" || status === "running";

const playstyleSchema = z.enum([
  "aggressive_baseliner", "defensive_baseliner", "counterpuncher", "all_court", "serve_and_volley", "big_server",
]);
type Playstyle = z.infer<typeof playstyleSchema>;

function derivePlaystyle(strokes: Stroke[]): Playstyle {
  const serves = strokes.filter(({ type }) => type === "serve").length;
  const volleys = strokes.filter(({ type }) => type === "volley").length;
  return serves && volleys && serves + volleys > strokes.length / 2 ? "serve_and_volley" : "all_court";
}

/** True while job `j` may still be processed: its clip is ready and both grants it needs are current. */
const usable = (policy: string) => `EXISTS (SELECT 1 FROM app.clips c JOIN app.consent_records v ON v.id = c.consent_id
  WHERE c.id = j.clip_id AND c.status = 'ready' AND (c.expires_at IS NULL OR c.expires_at > now())
    AND v.revoked_at IS NULL AND v.policy_version = ${policy}
    AND EXISTS (SELECT 1 FROM app.consent_records h WHERE h.user_id = j.user_id
      AND h.purpose = 'ai_coach_health_data' AND h.policy_version = ${policy} AND h.revoked_at IS NULL))`;

function transaction<T>(pool: Pool, work: (db: PoolClient) => Promise<T>) {
  const active = serviceTransaction.getStore();
  return active?.pool === pool ? work(active.client) : phaseTransaction(pool, work);
}

/**
 * Atomically checks quota and spend caps and records the reservation, job and outbox entry
 * (`published_at IS NULL`). The caller verifies consent and the upload in the same transaction.
 */
export function admitClipJob(
  pool: Pool, userId: string, clipId: string, terms: AdmissionTerms, now: number,
): Promise<{ jobId: string } | { reason: RejectionReason }> {
  return transaction(pool, async (db) => {
    // Global caps span users, so admissions serialize until commit.
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('ai-coach-spend', 0))");
    const date = new Date(now);
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth();
    const bounds = [
      Date.UTC(year, month, date.getUTCDate()), Date.UTC(year, month, date.getUTCDate() + 1),
      Date.UTC(year, month, 1), Date.UTC(year, month + 1, 1),
    ];
    // Started calls stay in their start period; only unused attempts follow the open job.
    const { rows: [sums] } = await db.query<Record<"analyses" | "own" | "today" | "month", string>>(
      `WITH spend AS (
        SELECT user_id, recorded_at, cost_microusd FROM app.ai_coach_spend_ledger
          WHERE recorded_at >= ${at("$4")} AND recorded_at < ${at("$5")}
        UNION ALL
        SELECT j.user_id, ${unsettledCallTime("$6")},
          j.reserved_cost_microusd / ${MAX_ATTEMPTS} * GREATEST(0,
            j.attempts - (SELECT count(*) FROM app.ai_coach_spend_ledger l WHERE l.job_id = j.id))
          FROM app.ai_coach_jobs j WHERE j.kind = 'clip_analysis' AND j.attempts > 0
        UNION ALL
        SELECT j.user_id, ${at("$6")}, j.reserved_cost_microusd / ${MAX_ATTEMPTS} * (${MAX_ATTEMPTS} - j.attempts)
          FROM app.ai_coach_jobs j WHERE j.kind = 'clip_analysis' AND j.attempts < ${MAX_ATTEMPTS}
            AND j.status IN ('queued', 'running') AND j.deleted_at IS NULL AND j.deadline_at > ${at("$6")}
      )
      SELECT (SELECT count(*) FROM app.ai_coach_jobs WHERE user_id = $1 AND kind = 'clip_analysis'
          AND admitted_at >= ${at("$4")} AND admitted_at < ${at("$5")}) AS analyses,
        COALESCE(sum(cost_microusd) FILTER (WHERE user_id = $1), 0) AS own,
        COALESCE(sum(cost_microusd) FILTER (WHERE recorded_at >= ${at("$2")} AND recorded_at < ${at("$3")}), 0) AS today,
        COALESCE(sum(cost_microusd), 0) AS month
        FROM spend WHERE recorded_at >= ${at("$4")} AND recorded_at < ${at("$5")}`,
      [userId, ...bounds, now],
    );
    const usage = {
      userAnalysesThisMonth: Number(sums.analyses), userSpendThisMonthMicroUsd: Number(sums.own),
      globalSpendTodayMicroUsd: Number(sums.today), globalSpendThisMonthMicroUsd: Number(sums.month),
    };
    if (!Object.values(usage).every(Number.isSafeInteger)) return { reason: "ledger_overflow" as const };
    const reason = checkCapacity(usage, terms);
    if (reason) return { reason };
    const { globalDailyCapMicroUsd: daily, globalMonthlyCapMicroUsd: monthly } = terms.limits;
    const { rows: [job] } = await db.query<{ id: string }>(
      `INSERT INTO app.ai_coach_jobs (user_id, kind, clip_id, idempotency_key, admitted_at, deadline_at,
          reserved_cost_microusd, admitted_daily_limit_microusd, admitted_monthly_limit_microusd)
        VALUES ($1, 'clip_analysis', $2::uuid, $2::text, ${at("$3")}, ${at("$4")}, $5, $6, $7) RETURNING id`,
      [userId, clipId, now, now + CLIP_DEADLINE_MS, reservationMicroUsd(terms), Math.min(daily, monthly), monthly],
    );
    return { jobId: job.id };
  });
}

/**
 * Charges the worst case for every started call that never settled. From startAttempt until release,
 * next_retry_at holds when the latest call started, which is the period its cost belongs to.
 */
async function chargeUnsettled(db: PoolClient, jobId: string, now: number) {
  await db.query(
    `INSERT INTO app.ai_coach_spend_ledger (job_id, user_id, attempt, cost_microusd, recorded_at)
      SELECT j.id, j.user_id, attempt, j.reserved_cost_microusd / ${MAX_ATTEMPTS},
        ${unsettledCallTime("$2")}
      FROM app.ai_coach_jobs j CROSS JOIN generate_series(1, j.attempts) AS attempt
      WHERE j.id = $1 ON CONFLICT (job_id, attempt) DO NOTHING`, [jobId, now],
  );
}

async function end(db: PoolClient, jobId: string, status: string, failureCode: string | null, now: number) {
  await chargeUnsettled(db, jobId, now);
  await db.query(
    `UPDATE app.ai_coach_jobs SET status = $2, failure_code = $3, finished_at = ${at("$4")},
      lease_owner = NULL, lease_expires_at = NULL, next_retry_at = NULL WHERE id = $1`,
    [jobId, status, failureCode, now],
  );
}

const fail = (db: PoolClient, jobId: string, reason: string, now: number) =>
  end(db, jobId, "failed", reason === "consent_withdrawn" ? "CONSENT_REVOKED" : reason, now);

export function expireClipJobs(pool: Pool, now: number, jobId?: string) {
  return transaction(pool, async (db) => {
    const { rows } = await db.query<Row>(
      `SELECT * FROM app.ai_coach_jobs WHERE kind = 'clip_analysis' AND status IN ('queued', 'running')
        AND deadline_at <= ${at("$1")} AND ($2::uuid IS NULL OR id = $2) FOR UPDATE SKIP LOCKED`, [now, jobId ?? null],
    );
    for (const row of rows) await end(db, row.id, "expired", "deadline_exceeded", now);
    // Revocation and purge fail jobs directly, leaving any call still in flight uncharged.
    const { rows: unsettled } = await db.query<{ id: string }>(
      `SELECT j.id FROM app.ai_coach_jobs j WHERE j.kind = 'clip_analysis' AND j.status = 'failed'
        AND j.deadline_at <= ${at("$1")} AND ($2::uuid IS NULL OR j.id = $2)
        AND j.attempts > (SELECT count(*) FROM app.ai_coach_spend_ledger l WHERE l.job_id = j.id)
        FOR UPDATE SKIP LOCKED`, [now, jobId ?? null],
    );
    for (const { id } of unsettled) await chargeUnsettled(db, id, now);
    return rows;
  });
}

export class PostgresCoachJobStore implements CoachWorkerStore {
  private workerAttempt?: { jobId: string; owner: string; clip: ClipAnalysisJob["clip"]; playstyle?: Playstyle };

  constructor(
    private readonly servicePool: Pool,
    private readonly tokenLimits: { maxInputTokens: number; maxOutputTokens: number },
    private readonly policyVersion = "v1",
  ) {}

  private get scopedPolicy() { return `ai-coach-clip:${this.policyVersion}`; }

  private toJob(row: Row): ClipAnalysisJob {
    return {
      id: row.id, userId: row.user_id, idempotencyKey: row.idempotency_key, consentVersion: this.scopedPolicy,
      clip: {
        uploadId: row.clip_id ?? "", sizeBytes: Number(row.size_bytes ?? 0), durationMs: row.duration_ms ?? 0,
        uploadCompletedAt: row.uploaded_at?.getTime() ?? 0,
      },
      statedInjuries: [], status: row.status, admittedAt: row.admitted_at.getTime(),
      deadlineAt: row.deadline_at.getTime(), attempts: row.attempts, ...this.tokenLimits,
      worstCaseCallMicroUsd: Number(row.reserved_cost_microusd) / MAX_ATTEMPTS,
      reservedMicroUsd: Number(row.reserved_cost_microusd), committedMicroUsd: 0,
      ...(row.lease_owner && row.lease_expires_at &&
        { lease: { owner: row.lease_owner, expiresAt: row.lease_expires_at.getTime() } }),
    };
  }

  /** Locks the job row for the rest of the transaction. */
  private withJob<T>(jobId: string, work: (db: PoolClient, row: Row | undefined, usable: boolean) => Promise<T>) {
    return transaction(this.servicePool, async (db) => {
      await db.query("SELECT 1 FROM app.ai_coach_jobs WHERE id = $1 FOR UPDATE", [jobId]);
      const { rows: [row] } = await db.query<Row & { usable: boolean }>(
        `SELECT j.*, m.size_bytes, m.duration_ms, COALESCE(m.upload_completed_at, k.updated_at) AS uploaded_at,
            (m.size_bytes IS NOT NULL AND ${usable("$2")}) AS usable
          FROM app.ai_coach_jobs j LEFT JOIN app.clips k ON k.id = j.clip_id
          LEFT JOIN LATERAL app.clip_processing_metadata(j.id) m ON true
          WHERE j.id = $1 AND j.kind = 'clip_analysis'`, [jobId, this.scopedPolicy],
      );
      return work(db, row, !!row && !row.deleted_at && row.usable);
    });
  }

  private holdsLease(row: Row | undefined, owner: string, now: number): row is Row {
    return !!row && open(row.status) && row.lease_owner === owner && !!row.lease_expires_at && +row.lease_expires_at > now;
  }

  /** A worker reporting back on a job failed under it still owes for the calls it started. */
  private async chargeFailed(db: PoolClient, row: Row | undefined, owner: string, now: number) {
    if (row?.status === "failed" && row.lease_owner === owner) await chargeUnsettled(db, row.id, now);
  }

  async pendingOutbox() {
    const { rows } = await this.servicePool.query<{ id: string }>(
      `SELECT j.id FROM app.ai_coach_jobs j WHERE j.kind = 'clip_analysis' AND j.status = 'queued'
        AND j.published_at IS NULL AND j.deleted_at IS NULL AND j.deadline_at > now() AND ${usable("$1")}
        ORDER BY j.admitted_at LIMIT 100`, [this.scopedPolicy],
    );
    return rows.map(({ id }) => id);
  }

  async markPublished(jobId: string) {
    await this.servicePool.query(
      `UPDATE app.ai_coach_jobs j SET published_at = clock_timestamp()
        WHERE j.id = $1 AND j.published_at IS NULL AND j.deleted_at IS NULL AND ${usable("$2")}`,
      [jobId, this.scopedPolicy],
    );
  }

  claim(jobId: string, owner: string, now: number, leaseMs: number) {
    return this.withJob(jobId, async (db, row, isUsable) => {
      if (!row || !open(row.status)) return { kind: "done" as const };
      if (now >= +row.deadline_at) {
        await end(db, jobId, "expired", "deadline_exceeded", now);
        return { kind: "done" as const };
      }
      if (!isUsable) {
        await fail(db, jobId, "consent_withdrawn", now);
        return { kind: "done" as const };
      }
      if (row.lease_expires_at && +row.lease_expires_at > now) return { kind: "leased" as const };
      if (row.next_retry_at && +row.next_retry_at > now) {
        return { kind: "backoff" as const, retryAt: row.next_retry_at.getTime() };
      }
      await db.query(`UPDATE app.ai_coach_jobs SET status = 'running', lease_owner = $2, lease_expires_at = ${at("$3")}
        WHERE id = $1`, [jobId, owner, now + leaseMs]);
      return {
        kind: "claimed" as const,
        job: this.toJob({ ...row, status: "running", lease_owner: owner, lease_expires_at: new Date(now + leaseMs) }),
      };
    });
  }

  providerForWorker(provider: ClipProvider): ClipProvider {
    return {
      mode: provider.mode,
      analyze: async (input) => {
        // runWorker processes deliveries serially. Keep the extension scoped to this lease and call.
        const attempt = this.workerAttempt;
        const response = await provider.analyze(input);
        if (!attempt || attempt.clip !== input.clip || input.signal.aborted || typeof response.result !== "string") return response;
        const bytes = Buffer.byteLength(response.result);
        if (bytes > MAX_CV_PROVIDER_RESULT_BYTES) return response;
        let decoded: unknown;
        try {
          decoded = JSON.parse(response.result);
        } catch {
          return response;
        }
        if (!decoded || typeof decoded !== "object" || Array.isArray(decoded) || !Object.hasOwn(decoded, "playstyle") ||
          !("playstyle" in decoded) || (bytes > MAX_PROVIDER_RESULT_BYTES && !("hud" in decoded))) return response;

        const { playstyle, ...result } = decoded;
        attempt.playstyle = playstyleSchema.safeParse(playstyle).data;
        return { ...response, result: JSON.stringify(result) };
      },
    };
  }

  startAttempt(jobId: string, owner: string, now: number) {
    return this.withJob(jobId, async (db, row, isUsable) => {
      if (!this.holdsLease(row, owner, now) || now >= +row.deadline_at || row.attempts >= MAX_ATTEMPTS) return null;
      if (!isUsable) return "consent_withdrawn" as const;
      // A call abandoned with its lease is charged before its start time is overwritten.
      await chargeUnsettled(db, jobId, now);
      await db.query(
        `UPDATE app.ai_coach_jobs SET attempts = attempts + 1, next_retry_at = GREATEST(${at("$2")}, admitted_at)
          WHERE id = $1`, [jobId, now],
      );
      const job = this.toJob({ ...row, attempts: row.attempts + 1 });
      // Like the reference ledger, the call in flight is committed at its worst case.
      const { rows: [{ settled }] } = await db.query<{ settled: string }>(
        "SELECT COALESCE(sum(cost_microusd), 0) AS settled FROM app.ai_coach_spend_ledger WHERE job_id = $1", [jobId],
      );
      this.workerAttempt = { jobId, owner, clip: job.clip };
      return { ...job, committedMicroUsd: Number(settled) + job.worstCaseCallMicroUsd };
    });
  }

  /** A call that outlived its job (revoked or deleted) is still recorded, and reported as stale. */
  settleCall(jobId: string, owner: string, attempt: number, actualCostMicroUsd: number, now: number) {
    return this.withJob(jobId, async (db, row, isUsable) => {
      if (!row || row.lease_owner !== owner || !row.lease_expires_at || +row.lease_expires_at <= now) return false;
      if (!Number.isSafeInteger(actualCostMicroUsd) || actualCostMicroUsd < 0 ||
        !Number.isInteger(attempt) || attempt < 1 || attempt > row.attempts) return false;
      const { rowCount } = await db.query(
        `INSERT INTO app.ai_coach_spend_ledger (job_id, user_id, attempt, cost_microusd, recorded_at)
          SELECT id, user_id, $3::int, $4::bigint, COALESCE(next_retry_at, ${at("$5")}) FROM app.ai_coach_jobs
          WHERE id = $1 AND user_id = $2 ON CONFLICT (job_id, attempt) DO NOTHING`,
        [jobId, row.user_id, attempt, actualCostMicroUsd, now],
      );
      if (!rowCount) return false;
      // RLS rejects updates to an open job that may no longer be processed.
      if (isUsable || row.status === "failed" || row.status === "expired") await db.query(
        `UPDATE app.ai_coach_jobs SET actual_cost_microusd =
          (SELECT sum(cost_microusd) FROM app.ai_coach_spend_ledger WHERE job_id = $1) WHERE id = $1`, [jobId],
      );
      return open(row.status) && !row.deleted_at;
    });
  }

  release(jobId: string, owner: string, retryAt: number, now: number) {
    if (this.workerAttempt?.jobId === jobId && this.workerAttempt.owner === owner) this.workerAttempt = undefined;
    return this.withJob(jobId, async (db, row, isUsable) => {
      if (!this.holdsLease(row, owner, now)) {
        await this.chargeFailed(db, row, owner, now);
        return false;
      }
      if (!isUsable) {
        await fail(db, jobId, "consent_withdrawn", now);
        return false;
      }
      await chargeUnsettled(db, jobId, now);
      await db.query(`UPDATE app.ai_coach_jobs SET status = 'queued', next_retry_at = ${at("$2")},
        lease_owner = NULL, lease_expires_at = NULL WHERE id = $1`, [jobId, retryAt]);
      return true;
    });
  }

  finish(jobId: string, owner: string, outcome: JobOutcome, now: number) {
    const attempt = this.workerAttempt;
    const matchesAttempt = attempt?.jobId === jobId && attempt.owner === owner;
    if (matchesAttempt) this.workerAttempt = undefined;
    return this.withJob(jobId, async (db, row, isUsable) => {
      if (!this.holdsLease(row, owner, now)) {
        await this.chargeFailed(db, row, owner, now);
        return false;
      }
      if (now >= +row.deadline_at) await end(db, jobId, "expired", "deadline_exceeded", now);
      else if (!isUsable) await fail(db, jobId, "consent_withdrawn", now);
      else if (outcome.status !== "succeeded") {
        await end(db, jobId, outcome.status, outcome.reason === "consent_withdrawn" ? "CONSENT_REVOKED" : outcome.reason, now);
      } else {
        const duration = row.duration_ms;
        if (!duration || (outcome.result.hud && outcome.result.hud.durationMs !== duration) || outcome.result.strokes.some((stroke) =>
          stroke.phases.some(({ atMs }) => atMs >= duration) ||
          stroke.swingPath.some(({ atMs, x, y }, i, points) =>
            atMs >= duration || (i > 0 && atMs <= points[i - 1].atMs) || x < 0 || x > 1 || y < 0 || y > 1),
        )) await fail(db, jobId, "invalid_result", now);
        else {
          const { feedback } = outcome.result;
          const overlay = hud(duration, outcome.result);
          const playstyle = (matchesAttempt ? attempt.playstyle : undefined) ?? derivePlaystyle(outcome.result.strokes);
          const { rows: [analysis] } = await db.query<{ id: string }>(
            `INSERT INTO app.clip_analyses (job_id, clip_id, user_id, playstyle, summary, recommendations, hud)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [
            jobId, row.clip_id, row.user_id, playstyle, feedback[0], JSON.stringify(feedback.slice(0, 8)),
            JSON.stringify(overlay),
          ]);
          const phases = new Map(overlay.markers.map(({ offsetMs, phase }) => [offsetMs, phase]));
          const frames = overlay.frames.map(({ offsetMs, points, angles, racketHeadSpeedMps }, index) => ({
            frame_index: index, timestamp_ms: offsetMs, stroke_phase: phases.get(offsetMs) ?? null,
            landmarks: points.map(({ landmark, x, y }) => ({ joint: landmark, x, y })),
            kinematics: { angles, racket_speed_m_s: racketHeadSpeedMps },
          }));
          await db.query(
            `INSERT INTO app.clip_analysis_frames
              (analysis_id, clip_id, user_id, frame_index, timestamp_ms, stroke_phase, landmarks, kinematics)
             SELECT $1, $2, $3, frame_index, timestamp_ms, stroke_phase, landmarks, kinematics
             FROM jsonb_to_recordset($4::jsonb) AS frames
              (frame_index int, timestamp_ms int, stroke_phase text, landmarks jsonb, kinematics jsonb)`,
            [analysis.id, row.clip_id, row.user_id, JSON.stringify(frames)],
          );
          await end(db, jobId, "succeeded", null, now);
        }
      }
      return true;
    });
  }

  async expireOverdue(now: number) {
    const rows = await expireClipJobs(this.servicePool, now);
    return rows.map((row) => this.toJob({ ...row, status: "expired" }));
  }
}
