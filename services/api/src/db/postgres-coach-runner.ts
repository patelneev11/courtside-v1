import {
  InMemoryQueue, assertSandboxProvider, publishOutbox, runWorker,
  type AdmissionTerms, type ClipProvider, type CoachEvent, type JobStore, type WorkerDeps,
} from "@courtside/ai-coach";
import type { Pool } from "pg";
import { unconfiguredCvWorker } from "../integrations/cv-worker-provider.js";
import type { ClipVideoStorage } from "./clip-video-storage.js";
import { PostgresCoachJobStore, type CoachWorkerStore } from "./postgres-coach-jobs.js";
import { phaseTransaction } from "./postgres-phase-transaction.js";

export const SANDBOX_COACH_TOKEN_LIMITS = { maxInputTokens: 4_000, maxOutputTokens: 2_000 } as const;

export const SANDBOX_COACH_TERMS: AdmissionTerms = {
  limits: {
    maxClipBytes: 50 * 1024 * 1024,
    maxClipDurationMs: 60_000,
    ...SANDBOX_COACH_TOKEN_LIMITS,
    worstCaseCallMicroUsd: 0,
    globalDailyCapMicroUsd: 100_000_000,
    globalMonthlyCapMicroUsd: 1_000_000_000,
  },
  userAllowance: { monthlyAnalyses: 30, monthlySpendCapMicroUsd: 50_000_000 },
};

export type PostgresCoachRunnerOptions = {
  policyVersion?: string;
  tokenLimits?: { maxInputTokens: number; maxOutputTokens: number };
  provider?: ClipProvider;
  clipVideo?: ClipVideoStorage;
  workerId?: string;
  pollIntervalMs?: number;
  purgeIntervalMs?: number;
  retryBackoffMs?: number;
  onEvent?: (event: CoachEvent) => void;
};

export class PostgresCoachRunner {
  readonly jobStore: PostgresCoachJobStore;
  private readonly queue = new InMemoryQueue({ maxReceiveCount: 5, visibilityTimeoutSeconds: 5 });
  private readonly workerDeps: WorkerDeps;
  private readonly pollIntervalMs: number;
  private readonly purgeIntervalMs: number;
  private readonly clipVideo?: ClipVideoStorage;
  private readonly controller = new AbortController();
  private started = false;
  private stopped = false;
  private pollTimer?: NodeJS.Timeout;
  private purgeTimer?: NodeJS.Timeout;
  private workerPromise: Promise<void> = Promise.resolve();
  private publishing: Promise<void> = Promise.resolve();
  private purging: Promise<{ purgedJobs: number; purgedClips: number }> = Promise.resolve({
    purgedJobs: 0, purgedClips: 0,
  });

  constructor(private readonly servicePool: Pool, options: PostgresCoachRunnerOptions = {}) {
    const provider = options.provider ?? unconfiguredCvWorker;
    this.clipVideo = options.clipVideo;
    assertSandboxProvider(provider);
    this.pollIntervalMs = options.pollIntervalMs ?? 250;
    this.purgeIntervalMs = options.purgeIntervalMs ?? 5_000;
    this.jobStore = new PostgresCoachJobStore(
      servicePool,
      options.tokenLimits ?? SANDBOX_COACH_TOKEN_LIMITS,
      options.policyVersion ?? "v1",
    );
    this.workerDeps = {
      workerId: options.workerId ?? "api-postgres-sandbox",
      store: this.jobStore as CoachWorkerStore as JobStore,
      queue: this.queue,
      provider: this.jobStore.providerForWorker(provider),
      retryBackoffMs: options.retryBackoffMs ?? 1_000,
      onEvent: options.onEvent ?? (() => {}),
    };
  }

  start() {
    if (this.started || this.stopped) return;
    this.started = true;
    this.workerPromise = runWorker(this.workerDeps, {
      idleMs: this.pollIntervalMs,
      signal: this.controller.signal,
    }).catch(() => {});
    this.publishing = this.publishing.then(() => this.recoverPublished()).then(() => this.publishPending()).catch(() => {});
    this.pollTimer = setInterval(() => this.poll(), this.pollIntervalMs);
    this.pollTimer.unref();
    this.purgeTimer = setInterval(() => this.schedulePurge(), this.purgeIntervalMs);
    this.purgeTimer.unref();
  }

  dispatch() {
    if (this.stopped) return;
    this.publishing = this.publishing.then(() => this.publishPending()).catch(() => {});
  }

  private poll() {
    if (this.stopped) return;
    this.publishing = this.publishing
      .then(() => this.recoverPublished(true))
      .then(() => this.publishPending())
      .catch(() => {});
  }

  schedulePurge() {
    if (this.stopped) return;
    this.purging = this.purging.then(() => this.runPurge()).catch(() => ({ purgedJobs: 0, purgedClips: 0 }));
  }

  purgeNow() {
    if (this.stopped) return Promise.resolve({ purgedJobs: 0, purgedClips: 0 });
    const run = this.purging.then(() => this.runPurge());
    this.purging = run.catch(() => ({ purgedJobs: 0, purgedClips: 0 }));
    return run;
  }

  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.controller.abort();
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.purgeTimer) clearInterval(this.purgeTimer);
    await Promise.allSettled([this.workerPromise, this.publishing, this.purging]);
  }

  private async publishPending() {
    if (this.stopped) return;
    await publishOutbox(this.jobStore as CoachWorkerStore as JobStore, this.queue);
  }

  private async recoverPublished(onlyExpiredOrStale = false) {
    if (this.stopped) return;
    const condition = onlyExpiredOrStale
      ? `((j.status = 'running' AND j.lease_expires_at <= now())
          OR (j.status = 'queued' AND j.published_at <= now() - interval '2 seconds'))`
      : `(j.lease_expires_at IS NULL OR j.lease_expires_at <= now())`;
    const { rows } = await this.servicePool.query<{ id: string }>(
      `SELECT j.id FROM app.ai_coach_jobs j
        WHERE j.kind = 'clip_analysis' AND j.status IN ('queued', 'running')
          AND j.published_at IS NOT NULL AND j.deleted_at IS NULL AND j.deadline_at > now()
          AND ${condition}
        ORDER BY j.admitted_at LIMIT 100`,
    );
    for (const { id } of rows) {
      if (this.stopped) return;
      await this.queue.send(JSON.stringify({ jobId: id }));
    }
  }

  private async runPurge() {
    if (this.stopped) return { purgedJobs: 0, purgedClips: 0 };
    let purgedJobs = 0;
    let purgedClips = 0;
    const { rows: deletedJobs } = await this.servicePool.query<{ id: string }>(
      `SELECT id FROM app.ai_coach_jobs
        WHERE kind = 'clip_analysis' AND deleted_at IS NOT NULL AND purged_at IS NULL
        ORDER BY deleted_at LIMIT 100`,
    );
    for (const { id } of deletedJobs) {
      if (this.stopped) break;
      try {
        await this.servicePool.query("SELECT app.purge_ai_coach_job($1)", [id]);
        purgedJobs += 1;
      } catch (error) {
        console.error("AI Coach job purge failed", { id, code: (error as NodeJS.ErrnoException)?.code });
      }
    }
    const { rows: expiredOrDeletedClips } = await this.servicePool.query<{ id: string }>(
      `SELECT id FROM app.clips
        WHERE purged_at IS NULL AND (status = 'deleted' OR (status = 'uploading' AND expires_at <= clock_timestamp()))
        ORDER BY updated_at LIMIT 100`,
    );
    for (const { id } of expiredOrDeletedClips) {
      if (this.stopped) break;
      try {
        const purged = await phaseTransaction(this.servicePool, async (db) => {
          const candidate = await db.query(
            `SELECT id FROM app.clips WHERE id = $1 AND purged_at IS NULL
              AND (status = 'deleted' OR (status = 'uploading' AND expires_at <= clock_timestamp())) FOR UPDATE`, [id],
          );
          if (!candidate.rowCount) return false;
          await this.clipVideo?.hardDelete(id);
          await db.query("SELECT app.purge_clip($1)", [id]);
          return true;
        });
        if (purged) purgedClips += 1;
      } catch (error) {
        console.error("AI Coach clip purge failed", { id, code: (error as NodeJS.ErrnoException)?.code });
      }
    }
    if (!this.stopped) await this.jobStore.expireOverdue(Date.now());
    return { purgedJobs, purgedClips };
  }
}
