import { checkCapacity, reservationMicroUsd, validateRequest, type AdmissionTerms, type Usage } from '../admission.js';
import { CLIP_DEADLINE_MS } from '../limits.js';
import type { AdmissionOutcome, JobOutcome, JobStore } from '../ports.js';
import type { ClipAnalysisJob } from '../schema.js';

const TERMINAL = new Set(['succeeded', 'failed', 'expired']);

/** In-memory fake of the Postgres job store. Not durable. */
export class InMemoryJobStore implements JobStore {
  private readonly jobs = new Map<string, ClipAnalysisJob>();
  private readonly outbox = new Set<string>();
  private sequence = 0;

  async admit(input: unknown, terms: AdmissionTerms, now: number): Promise<AdmissionOutcome> {
    const validated = validateRequest(input, terms, now);
    if (!validated.ok) return validated;
    const { request } = validated;

    const existing = [...this.jobs.values()].find(
      (job) => job.userId === request.userId && job.idempotencyKey === request.idempotencyKey,
    );
    if (existing) return { ok: true, job: structuredClone(existing), duplicate: true };

    const reason = checkCapacity(this.usage(request.userId, now), terms);
    if (reason) return { ok: false, reason };

    const job: ClipAnalysisJob = {
      ...request,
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
    for (const job of this.jobs.values()) {
      const admitted = new Date(job.admittedAt).toISOString();
      if (!admitted.startsWith(month)) continue;
      const spend = TERMINAL.has(job.status)
        ? job.committedMicroUsd
        : Math.max(job.reservedMicroUsd, job.committedMicroUsd);
      usage.globalSpendThisMonthMicroUsd += spend;
      if (admitted.startsWith(day)) usage.globalSpendTodayMicroUsd += spend;
      if (job.userId === userId) {
        usage.userAnalysesThisMonth += 1;
        usage.userSpendThisMonthMicroUsd += spend;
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
    job.status = 'running';
    job.lease = { owner, expiresAt: now + leaseMs };
    return { kind: 'claimed' as const, job: structuredClone(job) };
  }

  async startAttempt(jobId: string) {
    const job = this.require(jobId);
    job.attempts += 1;
    job.committedMicroUsd += job.worstCaseCallMicroUsd;
    return structuredClone(job);
  }

  async settleCall(jobId: string, actualCostMicroUsd: number) {
    const job = this.require(jobId);
    job.committedMicroUsd += actualCostMicroUsd - job.worstCaseCallMicroUsd;
  }

  async release(jobId: string, owner: string) {
    const job = this.require(jobId);
    if (TERMINAL.has(job.status) || job.lease?.owner !== owner) return;
    job.status = 'queued';
    delete job.lease;
  }

  async finish(jobId: string, owner: string, outcome: JobOutcome, now: number) {
    const job = this.require(jobId);
    if (TERMINAL.has(job.status) || job.lease?.owner !== owner) return false;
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

  async getForUser(jobId: string, userId: string) {
    const job = this.jobs.get(jobId);
    return job?.userId === userId ? structuredClone(job) : undefined;
  }

  private require(jobId: string): ClipAnalysisJob {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error(`Unknown job ${jobId}`);
    return job;
  }
}
