import { createHash, randomUUID } from 'node:crypto';
import {
  admissionTermsSchema,
  checkCapacity,
  checkConsent,
  checkUpload,
  reservationMicroUsd,
  validateRequest,
  type AdmissionTerms,
} from '../admission.js';
import { SpendOverflowError } from '../ledger-math.js';
import { CLIP_DEADLINE_MS, MAX_ATTEMPTS } from '../limits.js';
import type { AdmissionOutcome, JobOutcome, JobStore, WorkerLeaseResult } from '../ports.js';
import type { AdmissionRecords } from '../records.js';
import type { ClipAnalysisJob } from '../schema.js';
import { isTerminal, ReservationLedger } from './ledger.js';

function holdsLease(job: ClipAnalysisJob, owner: string, now: number): boolean {
  return !isTerminal(job) && job.lease?.owner === owner && job.lease.expiresAt > now;
}

/** In-memory fake of the Postgres job store. Not durable. */
export class InMemoryJobStore implements JobStore {
  private readonly jobs = new Map<string, ClipAnalysisJob>();
  private readonly outbox = new Set<string>();
  private readonly ledger = new ReservationLedger();
  private readonly idempotency = new Map<string, string>();
  private readonly analyzedUploads = new Map<string, string>();

  /** The sandbox reads mutable consent synchronously so no callback can interleave before committing. */
  constructor(private readonly records: Omit<AdmissionRecords, 'subject'> & {
    subject: (userId: string) => Record<string, unknown> | null | undefined;
  }, private readonly newJobId: () => string = randomUUID) {}

  async admit(userId: string, input: unknown, suppliedTerms: AdmissionTerms, now: number): Promise<AdmissionOutcome> {
    const parsed = admissionTermsSchema.safeParse(suppliedTerms);
    if (!parsed.success) return { ok: false, reason: 'invalid_terms' };
    const terms = parsed.data;
    const validated = validateRequest(input, terms);
    if (!validated.ok) return validated;
    const { uploadId, ...request } = validated.request;
    // Read before the check-and-insert below, which must not yield.
    const [subject, upload] = await Promise.all([this.records.subject(userId), this.records.upload(uploadId)]);

    const consent = checkConsent(subject);
    if (!consent.ok) return consent;

    const key = JSON.stringify([userId, request.idempotencyKey]);
    const uploadKey = createHash('sha256').update(JSON.stringify([userId, uploadId])).digest('hex');
    const replayId = this.idempotency.get(key);
    const existingId = this.analyzedUploads.get(uploadKey);
    if (replayId !== undefined && replayId !== existingId) return { ok: false, reason: 'idempotency_conflict' };
    if (existingId !== undefined) {
      const existing = this.require(existingId);
      if (existing.erasedAt !== undefined) return { ok: false, reason: 'upload_not_found' };
      this.idempotency.set(key, existingId);
      return { ok: true, job: structuredClone(existing), duplicate: true };
    }

    const checked = checkUpload(upload, userId, uploadId, terms, now);
    if (!checked.ok) return checked;

    try {
      const reason = checkCapacity(this.ledger.usage(this.jobs.values(), userId, now), terms);
      if (reason) return { ok: false, reason };
    } catch (error) {
      if (!(error instanceof SpendOverflowError)) throw error;
      return { ok: false, reason: 'ledger_overflow' };
    }

    const job: ClipAnalysisJob = {
      ...request,
      userId,
      clip: checked.clip,
      consentVersion: consent.consentVersion,
      id: this.newJobId(),
      status: 'queued',
      admittedAt: now,
      deadlineAt: now + CLIP_DEADLINE_MS,
      attempts: 0,
      maxInputTokens: terms.limits.maxInputTokens,
      maxOutputTokens: terms.limits.maxOutputTokens,
      worstCaseCallMicroUsd: terms.limits.worstCaseCallMicroUsd,
      reservedMicroUsd: reservationMicroUsd(terms),
      committedMicroUsd: 0,
    };
    this.jobs.set(job.id, job);
    this.idempotency.set(key, job.id);
    this.analyzedUploads.set(uploadKey, job.id);
    this.outbox.add(job.id);
    return { ok: true, job: structuredClone(job), duplicate: false };
  }

  async pendingOutbox() {
    return [...this.outbox];
  }

  async markPublished(jobId: string) {
    this.outbox.delete(jobId);
  }

  async claim(jobId: string, owner: string, now: number, leaseMs: number) {
    const job = this.jobs.get(jobId);
    if (!job || isTerminal(job)) return { kind: 'done' as const };
    if (job.lease && job.lease.expiresAt > now) return { kind: 'leased' as const };
    if (job.retryAt && job.retryAt > now) return { kind: 'backoff' as const, retryAt: job.retryAt };
    job.status = 'running';
    job.lease = { owner, expiresAt: now + leaseMs };
    return { kind: 'claimed' as const, job: structuredClone(job) };
  }

  async startAttempt(jobId: string, owner: string, now: number) {
    const job = this.require(jobId);
    if (!holdsLease(job, owner, now) || now >= job.deadlineAt || job.attempts >= MAX_ATTEMPTS) return null;
    if (!this.hasJobConsent(job)) return 'consent_withdrawn' as const;
    const attempt = job.attempts + 1;
    this.ledger.commit(job, attempt, now);
    job.attempts = attempt;
    return structuredClone(job);
  }

  async settleCall(jobId: string, owner: string, attempt: number, actualCostMicroUsd: number, now: number) {
    const job = this.require(jobId);
    if (!holdsLease(job, owner, now)) return false;
    return this.ledger.settle(job, attempt, actualCostMicroUsd);
  }

  async release(jobId: string, owner: string, retryAt: number, now: number): Promise<WorkerLeaseResult> {
    const job = this.require(jobId);
    if (!holdsLease(job, owner, now)) return false;
    if (!this.hasJobConsent(job)) {
      this.finishJob(job, { status: 'failed', reason: 'consent_withdrawn' }, now);
      return 'consent_withdrawn';
    }
    job.status = 'queued';
    job.retryAt = retryAt;
    delete job.lease;
    return true;
  }

  async finish(jobId: string, owner: string, outcome: JobOutcome, now: number): Promise<WorkerLeaseResult> {
    const job = this.require(jobId);
    if (!holdsLease(job, owner, now)) return false;
    if (!this.hasJobConsent(job)) {
      outcome = { status: 'failed', reason: 'consent_withdrawn' };
    }
    this.finishJob(job, outcome, now);
    return outcome.status === 'failed' && outcome.reason === 'consent_withdrawn' ? 'consent_withdrawn' : true;
  }

  private hasJobConsent(job: ClipAnalysisJob): boolean {
    const consent = checkConsent(this.records.subject(job.userId));
    return consent.ok && consent.consentVersion === job.consentVersion;
  }

  private finishJob(job: ClipAnalysisJob, outcome: JobOutcome, now: number): void {
    job.status = outcome.status;
    if (outcome.status === 'succeeded') job.result = outcome.result;
    else job.failureReason = outcome.reason;
    job.finishedAt = now;
    delete job.lease;
  }

  async expireOverdue(now: number) {
    const expired: ClipAnalysisJob[] = [];
    for (const job of this.jobs.values()) {
      if (isTerminal(job) || now < job.deadlineAt) continue;
      job.status = 'expired';
      job.failureReason = 'deadline_exceeded';
      job.finishedAt = now;
      delete job.lease;
      expired.push(structuredClone(job));
    }
    return expired;
  }

  async deleteUserData(userId: string, now: number) {
    return this.erase((job) => job.userId === userId, now);
  }

  async purgeFinishedBefore(cutoff: number) {
    return this.erase((job) => job.finishedAt !== undefined && job.finishedAt < cutoff, Date.now());
  }

  async getForUser(jobId: string, userId: string) {
    const job = this.jobs.get(jobId);
    return job?.userId === userId && job.erasedAt === undefined ? structuredClone(job) : undefined;
  }

  private erase(matches: (job: ClipAnalysisJob) => boolean, now: number): number {
    let erased = 0;
    for (const job of this.jobs.values()) {
      if (job.erasedAt !== undefined || !matches(job)) continue;
      if (!isTerminal(job)) {
        job.status = 'expired';
        job.finishedAt = now;
      }
      job.erasedAt = now;
      for (const [key, id] of this.idempotency) {
        if (id === job.id) this.idempotency.delete(key);
      }
      job.idempotencyKey = '';
      job.consentVersion = '';
      job.statedInjuries = [];
      job.clip = { uploadId: '', sizeBytes: 0, durationMs: 0, uploadCompletedAt: 0 };
      delete job.result;
      delete job.lease;
      delete job.retryAt;
      this.outbox.delete(job.id);
      erased += 1;
    }
    return erased;
  }

  private require(jobId: string): ClipAnalysisJob {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error(`Unknown job ${jobId}`);
    return job;
  }
}
