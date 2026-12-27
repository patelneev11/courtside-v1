import type { AdmissionTerms, RejectionReason } from './admission.js';
import type { PROVIDER_INSTRUCTIONS, UntrustedData } from './boundary.js';
import type { describeError, describeMessage } from './redact.js';
import type { Clip, ClipAnalysisJob, ClipAnalysisResult, FailureReason, JobStatus } from './schema.js';

export type AdmissionOutcome =
  | { ok: true; job: ClipAnalysisJob; duplicate: boolean }
  | { ok: false; reason: RejectionReason };

export type JobOutcome =
  | { status: 'succeeded'; result: ClipAnalysisResult }
  | { status: 'failed' | 'expired'; reason: FailureReason };

export interface OutboxStore {
  pendingOutbox(): Promise<string[]>;
  markPublished(jobId: string): Promise<void>;
}

export type WorkerLeaseResult = boolean | 'consent_withdrawn';

export interface WorkerJobStore {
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
   * Checks current consent (including the admitted version) in the same transaction; returns
   * 'consent_withdrawn' without counting a call if it no longer matches.
   */
  startAttempt(jobId: string, owner: string, now: number): Promise<ClipAnalysisJob | 'consent_withdrawn' | null>;
  /** Settle once, recording actual spend even for an overrun. False for duplicate or stale settlement.
   * Throws SpendOverflowError after recording the call if its job total cannot be represented safely.
   */
  settleCall(jobId: string, owner: string, attempt: number, actualCostMicroUsd: number, now: number): Promise<boolean>;
  /**
   * Returns the job to the queue; it cannot be claimed before `retryAt`, whichever delivery asks.
   * False, changing nothing, if `owner` no longer holds an unexpired lease.
   * 'consent_withdrawn' if the job was failed instead of requeued because consent no longer matches.
   */
  release(jobId: string, owner: string, retryAt: number, now: number): Promise<WorkerLeaseResult>;
  /**
   * Persists the single terminal result. False if the job is already terminal or the lease was lost or expired.
   * 'consent_withdrawn' if the job was failed because consent no longer matches.
   */
  finish(jobId: string, owner: string, outcome: JobOutcome, now: number): Promise<WorkerLeaseResult>;
  expireOverdue(now: number): Promise<ClipAnalysisJob[]>;
}

/** Postgres-owned job state. */
export interface JobStore extends WorkerJobStore, OutboxStore {
  /**
   * Atomically records the idempotency key, quota and spend reservation, job and outbox entry.
   * A repeated key for the same upload, or the same owned upload under a new key, returns the existing
   * job without charging again. Reusing a key for another upload conflicts.
   * `userId` comes from the authenticated session, never the request. Consent, age, upload ownership
   * and clip metadata are read from server records, and consent is checked on replays too.
   */
  admit(userId: string, input: unknown, terms: AdmissionTerms, now: number): Promise<AdmissionOutcome>;
  /**
   * Deletion request: erases the health data, clip reference and result of all the user's jobs, ending
   * any in flight. Keeps the user ID, dates and costs so deletion cannot reset quota or spend caps.
   * Returns the number of jobs erased.
   */
  deleteUserData(userId: string, now: number): Promise<number>;
  /** Retention: erases the same data from jobs that finished before `cutoff`. */
  purgeFinishedBefore(cutoff: number): Promise<number>;
  /** Authorized status poll: undefined unless the job belongs to userId and has not been erased. */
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
  /** Trusted. Adapters must send this as the system prompt and `untrustedData` only as user content. */
  instructions: typeof PROVIDER_INSTRUCTIONS;
  untrustedData: UntrustedData;
  clip: Clip;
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
  /** Raw JSON, not a decoded response. Adapters must also bound bytes while reading any stream. */
  analyze(input: ProviderInput): Promise<{ result: string; usage: CallUsage }>;
}

/** The type does not bind JavaScript callers or casts, so the worker checks before using a provider. */
export function assertSandboxProvider({ mode }: ClipProvider): void {
  if (mode !== 'mock' && mode !== 'sandbox') throw new Error('Only mock and sandbox providers are allowed');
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
      | ({ estimated: false; overrun?: true } & CallUsage)
      | { estimated: true }
    ))
  | { type: 'job_finished'; jobId: string; status: JobStatus; reason?: FailureReason; latencyMs: number }
  | ({ type: 'message_rejected' | 'dead_letter' } & ReturnType<typeof describeMessage>)
  | ({ type: 'worker_error' } & ReturnType<typeof describeError>);
