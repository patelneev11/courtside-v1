import type { AdmissionTerms, RejectionReason } from './admission.js';
import type { Clip, ClipAnalysisJob, ClipAnalysisResult, FailureReason, JobStatus } from './schema.js';

export type AdmissionOutcome =
  | { ok: true; job: ClipAnalysisJob; duplicate: boolean }
  | { ok: false; reason: RejectionReason };

export type JobOutcome =
  | { status: 'succeeded'; result: ClipAnalysisResult }
  | { status: 'failed' | 'expired'; reason: FailureReason };

/** Postgres-owned job state. */
export interface JobStore {
  /**
   * Atomically records the idempotency key, quota and spend reservation, job and outbox entry.
   * A repeated (userId, idempotencyKey) returns the existing job without charging again.
   * `userId` comes from the authenticated session, never the request. Consent, age, upload ownership
   * and clip metadata are read from server records, and consent is checked on replays too.
   */
  admit(userId: string, input: unknown, terms: AdmissionTerms, now: number): Promise<AdmissionOutcome>;
  pendingOutbox(): Promise<string[]>;
  markPublished(jobId: string): Promise<void>;
  /** Leases a non-terminal job whose lease is free or expired and whose retry backoff has passed. */
  claim(
    jobId: string,
    owner: string,
    now: number,
    leaseMs: number,
  ): Promise<
    | { kind: 'claimed'; job: ClipAnalysisJob }
    | { kind: 'backoff'; retryAt: number }
    | { kind: 'leased' }
    | { kind: 'done' }
  >;
  /**
   * Counts a provider call and commits its worst-case cost until settled. Spend caps count the cost
   * in the day and month of `now`, not of admission. Atomically returns null, counting nothing, unless
   * `owner` holds an unexpired lease and the job is within its deadline and attempt limit.
   */
  startAttempt(jobId: string, owner: string, now: number): Promise<ClipAnalysisJob | null>;
  /** False, leaving the worst case committed, if `owner` no longer holds an unexpired lease. */
  settleCall(jobId: string, owner: string, attempt: number, actualCostMicroUsd: number, now: number): Promise<boolean>;
  /**
   * Returns the job to the queue; it cannot be claimed before `retryAt`, whichever delivery asks.
   * False, changing nothing, if `owner` no longer holds an unexpired lease.
   */
  release(jobId: string, owner: string, retryAt: number, now: number): Promise<boolean>;
  /** Persists the single terminal result. False if the job is already terminal or the lease was lost or expired. */
  finish(jobId: string, owner: string, outcome: JobOutcome, now: number): Promise<boolean>;
  expireOverdue(now: number): Promise<ClipAnalysisJob[]>;
  /** Authorized status poll: undefined unless the job belongs to userId. */
  getForUser(jobId: string, userId: string): Promise<ClipAnalysisJob | undefined>;
}

export interface Delivery {
  body: string;
  receiptHandle: string;
}

/** SQS semantics: at-least-once delivery; redrive to the dead-letter queue is queue configuration. */
export interface JobQueue {
  send(body: string): Promise<void>;
  receive(): Promise<Delivery | null>;
  delete(receiptHandle: string): Promise<void>;
  changeVisibility(receiptHandle: string, seconds: number): Promise<void>;
}

export interface ProviderInput {
  clip: Clip;
  statedInjuries: string[];
  maxInputTokens: number;
  maxOutputTokens: number;
  timeoutMs: number;
  signal: AbortSignal;
}

export interface CallUsage {
  inputTokens: number;
  outputTokens: number;
  modelCostMicroUsd: number;
  videoCostMicroUsd: number;
}

export interface ClipProvider {
  /** Live providers are behind a founder gate (ADR 0006). */
  readonly mode: 'mock' | 'sandbox';
  analyze(input: ProviderInput): Promise<{ result: unknown; usage: CallUsage }>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export type CoachEvent =
  | ({ type: 'model_call'; jobId: string; attempt: number; mode: ClipProvider['mode']; costMicroUsd: number } & (
      | ({ estimated: false } & CallUsage)
      | { estimated: true }
    ))
  | { type: 'job_finished'; jobId: string; status: JobStatus; reason?: FailureReason; latencyMs: number }
  | { type: 'message_rejected'; body: string }
  | { type: 'dead_letter'; body: string }
  | { type: 'worker_error'; error: unknown };
