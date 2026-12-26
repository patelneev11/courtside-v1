import {
  checkCapacity,
  checkConsent,
  checkUpload,
  reservationMicroUsd,
  validateRequest,
  type AdmissionTerms,
  type Usage,
} from '../admission.js';
import { CLIP_DEADLINE_MS, MAX_ATTEMPTS } from '../limits.js';
import type { AdmissionOutcome, JobOutcome, JobStore } from '../ports.js';
import type { AdmissionRecords } from '../records.js';
import type { ClipAnalysisJob } from '../schema.js';

const TERMINAL = new Set(['succeeded', 'failed', 'expired']);

function holdsLease(job: ClipAnalysisJob, owner: string, now: number): boolean {
  return !TERMINAL.has(job.status) && job.lease?.owner === owner && job.lease.expiresAt > now;
}

/** In-memory fake of the Postgres job store. Not durable. */
export class InMemoryJobStore implements JobStore {
  private readonly jobs = new Map<string, ClipAnalysisJob>();
  private readonly outbox = new Set<string>();
  private readonly calls = new Map<string, { recordedAt: number; costMicroUsd: number }>();
  private sequence = 0;

  constructor(private readonly records: AdmissionRecords) {}

  async admit(userId: string, input: unknown, terms: AdmissionTerms, now: number): Promise<AdmissionOutcome> {
    const validated = validateRequest(input, terms);
    if (!validated.ok) return validated;
    const { uploadId, ...request } = validated.request;
    // Read before the check-and-insert below, which must not yield.
    const [subject, upload] = await Promise.all([this.records.subject(userId), this.records.upload(uploadId)]);

    const consent = checkConsent(subject);
    if (!consent.ok) return consent;

    const existing = [...this.jobs.values()].find(
      (job) => job.userId === userId && job.idempotencyKey === request.idempotencyKey,
    );
    if (existing) return { ok: true, job: structuredClone(existing), duplicate: true };

    const checked = checkUpload(upload, userId, uploadId, terms, now);
    if (!checked.ok) return checked;

    const reason = checkCapacity(this.usage(userId, now), terms);
    if (reason) return { ok: false, reason };

    const job: ClipAnalysisJob = {
      ...request,
      userId,
      clip: checked.clip,
      consentVersion: consent.consentVersion,
      id: `job-${++this.sequence}`,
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
    this.outbox.add(job.id);
    return { ok: true, job: structuredClone(job), duplicate: false };
  }

  private usage(userId: string, now: number): Usage {
    const day = new Date(now).toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    const usage: Usage = {
      userAnalysesThisMonth: 0,
      userSpendThisMonthMicroUsd: 0,
      globalSpendTodayMicroUsd: 0,
      globalSpendThisMonthMicroUsd: 0,
    };
    const addSpend = (userOwnsIt: boolean, recordedAt: number, microUsd: number) => {
      const recorded = new Date(recordedAt).toISOString();
      if (!recorded.startsWith(month)) return;
      usage.globalSpendThisMonthMicroUsd += microUsd;
      if (recorded.startsWith(day)) usage.globalSpendTodayMicroUsd += microUsd;
      if (userOwnsIt) usage.userSpendThisMonthMicroUsd += microUsd;
    };
    for (const job of this.jobs.values()) {
      const own = job.userId === userId;
      if (own && new Date(job.admittedAt).toISOString().startsWith(month)) usage.userAnalysesThisMonth += 1;
      // A live job can still spend its unused reservation in the current period.
      if (!TERMINAL.has(job.status) && now < job.deadlineAt) {
        addSpend(own, now, Math.max(0, job.reservedMicroUsd - job.committedMicroUsd));
      }
      for (let attempt = 1; attempt <= job.attempts; attempt++) {
        const call = this.calls.get(`${job.id}:${attempt}`)!;
        addSpend(own, call.recordedAt, call.costMicroUsd);
      }
    }
    return usage;
  }

  async pendingOutbox() {
    return [...this.outbox];
  }

  async markPublished(jobId: string) {
    this.outbox.delete(jobId);
  }

  async claim(jobId: string, owner: string, now: number, leaseMs: number) {
    const job = this.jobs.get(jobId);
    if (!job || TERMINAL.has(job.status)) return { kind: 'done' as const };
    if (job.lease && job.lease.expiresAt > now) return { kind: 'leased' as const };
    if (job.retryAt && job.retryAt > now) return { kind: 'backoff' as const, retryAt: job.retryAt };
    job.status = 'running';
    job.lease = { owner, expiresAt: now + leaseMs };
    return { kind: 'claimed' as const, job: structuredClone(job) };
  }

  async startAttempt(jobId: string, owner: string, now: number) {
    const job = this.require(jobId);
    if (!holdsLease(job, owner, now) || now >= job.deadlineAt || job.attempts >= MAX_ATTEMPTS) return null;
    job.attempts += 1;
    job.committedMicroUsd += job.worstCaseCallMicroUsd;
    this.calls.set(`${jobId}:${job.attempts}`, { recordedAt: now, costMicroUsd: job.worstCaseCallMicroUsd });
    return structuredClone(job);
  }

  async settleCall(jobId: string, owner: string, attempt: number, actualCostMicroUsd: number, now: number) {
    const job = this.require(jobId);
    if (!holdsLease(job, owner, now)) return false;
    if (!Number.isSafeInteger(actualCostMicroUsd) || actualCostMicroUsd < 0) return false;
    const call = this.calls.get(`${jobId}:${attempt}`);
    if (!call) throw new Error(`Unknown call ${jobId}:${attempt}`);
    job.committedMicroUsd += actualCostMicroUsd - call.costMicroUsd;
    call.costMicroUsd = actualCostMicroUsd;
    return true;
  }

  async release(jobId: string, owner: string, retryAt: number, now: number) {
    const job = this.require(jobId);
    if (!holdsLease(job, owner, now)) return false;
    job.status = 'queued';
    job.retryAt = retryAt;
    delete job.lease;
    return true;
  }

  async finish(jobId: string, owner: string, outcome: JobOutcome, now: number) {
    const job = this.require(jobId);
    if (!holdsLease(job, owner, now)) return false;
    job.status = outcome.status;
    if (outcome.status === 'succeeded') job.result = outcome.result;
    else job.failureReason = outcome.reason;
    job.finishedAt = now;
    delete job.lease;
    return true;
  }

  async expireOverdue(now: number) {
    const expired: ClipAnalysisJob[] = [];
    for (const job of this.jobs.values()) {
      if (TERMINAL.has(job.status) || now < job.deadlineAt) continue;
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
      if (!TERMINAL.has(job.status)) {
        job.status = 'expired';
        job.finishedAt = now;
      }
      job.erasedAt = now;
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
