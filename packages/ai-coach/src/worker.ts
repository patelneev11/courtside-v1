import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { SpendOverflowError } from './ledger-math.js';
import { CLIP_ATTEMPT_TIMEOUT_MS, MAX_ATTEMPTS, MAX_CV_PROVIDER_RESULT_BYTES, MAX_PROVIDER_RESULT_BYTES } from './limits.js';
import {
  ProviderError,
  assertSandboxProvider,
  type ClipProvider,
  type CoachEvent,
  type Delivery,
  type JobOutcome,
  type JobQueue,
  type ProviderInput,
  type WorkerJobStore,
} from './ports.js';
import { delimitUntrusted, PROVIDER_INSTRUCTIONS } from './boundary.js';
import { describeError, describeMessage } from './redact.js';
import { renderCoachingResult } from './safety.js';
import {
  callUsageSchema,
  providerResultSchema,
  providerResultShape,
  queueMessageSchema,
  type Clip,
  type ClipAnalysisJob,
  type ProviderResult,
} from './schema.js';

const LEASE_GRACE_MS = 5_000;
const CONSENT_WITHDRAWN = { status: 'failed', reason: 'consent_withdrawn' } as const;

export interface WorkerDeps {
  workerId: string;
  store: WorkerJobStore;
  queue: JobQueue;
  provider: ClipProvider;
  retryBackoffMs: number;
  onEvent: (event: CoachEvent) => void;
}

function parseJobId(body: string): string | null {
  try {
    return queueMessageSchema.parse(JSON.parse(body)).jobId;
  } catch {
    return null;
  }
}

function fitsClip(result: ProviderResult, { durationMs }: Clip): boolean {
  return (!result.hud || result.hud.durationMs <= durationMs) && result.strokes.every(({ phases, swingPath }) =>
    [...phases, ...swingPath].every((point) => point.atMs < durationMs),
  );
}

async function callWithTimeout(provider: ClipProvider, input: Omit<ProviderInput, 'signal'>) {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Reject before aborting so an abort listener cannot win the race.
      reject(new ProviderError('provider_timeout', true));
      controller.abort();
    }, input.timeoutMs);
  });
  try {
    return await Promise.race([provider.analyze({ ...input, signal: controller.signal }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function emitFinished(deps: WorkerDeps, job: ClipAnalysisJob, outcome: JobOutcome, now: number) {
  deps.onEvent({
    type: 'job_finished',
    jobId: job.id,
    status: outcome.status,
    reason: outcome.status === 'succeeded' ? undefined : outcome.reason,
    latencyMs: now - job.admittedAt,
  });
}

export async function processDelivery(deps: WorkerDeps, delivery: Delivery): Promise<void> {
  const { store, queue, provider, workerId } = deps;
  assertSandboxProvider(provider);
  const jobId = parseJobId(delivery.body);
  if (jobId === null) {
    // Left on the queue so redrive moves it to the dead-letter queue.
    deps.onEvent({ type: 'message_rejected', ...describeMessage(delivery.body) });
    return;
  }

  const leaseMs = CLIP_ATTEMPT_TIMEOUT_MS + LEASE_GRACE_MS;
  // Unique per claim, so an earlier claim by this worker cannot act on a later lease.
  const owner = `${workerId}:${randomUUID()}`;
  const claim = await store.claim(jobId, owner, Date.now(), leaseMs);
  if (claim.kind === 'leased') return;
  if (claim.kind === 'done') return queue.delete(delivery.receiptHandle);
  if (claim.kind === 'backoff') {
    return queue.changeVisibility(delivery.receiptHandle, Math.ceil((claim.retryAt - Date.now()) / 1000));
  }
  let job = claim.job;

  const complete = async (outcome: JobOutcome, now: number) => {
    emitFinished(deps, job, outcome, now);
    await queue.delete(delivery.receiptHandle);
  };

  const finish = async (outcome: JobOutcome) => {
    const now = Date.now();
    const finished = await store.finish(job.id, owner, outcome, now);
    if (finished) await complete(finished === 'consent_withdrawn' ? CONSENT_WITHDRAWN : outcome, now);
  };

  const remainingMs = job.deadlineAt - Date.now();
  if (remainingMs <= 0) return finish({ status: 'expired', reason: 'deadline_exceeded' });
  if (job.attempts >= MAX_ATTEMPTS) return finish({ status: 'failed', reason: 'attempts_exhausted' });

  await queue.changeVisibility(delivery.receiptHandle, Math.ceil(leaseMs / 1000));
  const started = await store.startAttempt(job.id, owner, Date.now());
  if (started === 'consent_withdrawn') return finish(CONSENT_WITHDRAWN);
  // Left on the queue: redelivery resolves whatever state the job is now in.
  if (!started || Date.now() >= started.lease!.expiresAt) return;
  job = started;
  if (Date.now() >= job.deadlineAt) return finish({ status: 'expired', reason: 'deadline_exceeded' });
  const call = { type: 'model_call', jobId: job.id, attempt: job.attempts, mode: provider.mode } as const;

  let response;
  try {
    response = await callWithTimeout(provider, {
      clip: job.clip,
      instructions: PROVIDER_INSTRUCTIONS,
      untrustedData: delimitUntrusted(job.statedInjuries),
      maxInputTokens: job.maxInputTokens,
      maxOutputTokens: job.maxOutputTokens,
      timeoutMs: Math.min(CLIP_ATTEMPT_TIMEOUT_MS, job.deadlineAt - Date.now()),
    });
  } catch (error) {
    deps.onEvent({ ...call, estimated: true, costMicroUsd: job.worstCaseCallMicroUsd });
    const timedOut = error instanceof ProviderError && error.message === 'provider_timeout';
    if (Date.now() >= job.deadlineAt) return finish({ status: 'expired', reason: 'deadline_exceeded' });
    const canRetry =
      error instanceof ProviderError &&
      error.retryable &&
      job.attempts < MAX_ATTEMPTS &&
      job.deadlineAt - Date.now() > deps.retryBackoffMs &&
      job.worstCaseCallMicroUsd <= job.reservedMicroUsd - job.committedMicroUsd;
    if (canRetry) {
      const now = Date.now();
      const released = await store.release(job.id, owner, now + deps.retryBackoffMs, now);
      if (released === 'consent_withdrawn') return complete(CONSENT_WITHDRAWN, now);
      if (!released) return;
      return queue.changeVisibility(delivery.receiptHandle, Math.ceil(deps.retryBackoffMs / 1000));
    }
    return finish({ status: 'failed', reason: timedOut ? 'provider_timeout' : 'provider_error' });
  }

  const usage = callUsageSchema.safeParse(response?.usage);
  let overrun = false;
  let settled = false;
  if (usage.success) {
    const costMicroUsd = usage.data.modelCostMicroUsd + usage.data.videoCostMicroUsd;
    overrun = costMicroUsd > job.worstCaseCallMicroUsd ||
      costMicroUsd > job.reservedMicroUsd - (job.committedMicroUsd - job.worstCaseCallMicroUsd);
    try {
      settled = await store.settleCall(job.id, owner, job.attempts, costMicroUsd, Date.now());
    } catch (error) {
      if (!(error instanceof SpendOverflowError)) throw error;
      overrun = true;
      settled = true;
    }
    deps.onEvent({ ...call, ...usage.data, estimated: false, costMicroUsd, ...(overrun && { overrun: true }) });
  } else {
    deps.onEvent({ ...call, estimated: true, costMicroUsd: job.worstCaseCallMicroUsd });
  }

  if (Date.now() >= job.deadlineAt) return finish({ status: 'expired', reason: 'deadline_exceeded' });
  if (!usage.success) return finish({ status: 'failed', reason: 'invalid_result' });
  if (!settled) return;
  if (overrun) return finish({ status: 'failed', reason: 'cost_overrun' });
  if (usage.data.inputTokens > job.maxInputTokens || usage.data.outputTokens > job.maxOutputTokens) {
    return finish({ status: 'failed', reason: 'token_limit_exceeded' });
  }
  let decoded: unknown;
  let bytes: number;
  try {
    if (typeof response.result !== 'string' || (bytes = Buffer.byteLength(response.result)) > MAX_CV_PROVIDER_RESULT_BYTES) {
      return finish({ status: 'failed', reason: 'invalid_result' });
    }
    decoded = JSON.parse(response.result);
  } catch {
    return finish({ status: 'failed', reason: 'invalid_result' });
  }
  if (bytes > MAX_PROVIDER_RESULT_BYTES && (!decoded || typeof decoded !== 'object' || !('hud' in decoded))) {
    return finish({ status: 'failed', reason: 'invalid_result' });
  }
  const result = providerResultSchema.safeParse(decoded);
  if (!result.success) {
    const reason = providerResultShape.safeParse(decoded).success ? 'unsafe_result' : 'invalid_result';
    return finish({ status: 'failed', reason });
  }
  if (!fitsClip(result.data, job.clip)) return finish({ status: 'failed', reason: 'invalid_result' });
  const safe = renderCoachingResult(result.data, job.statedInjuries.length);
  return finish(safe ? { status: 'succeeded', result: safe } : { status: 'failed', reason: 'unsafe_result' });
}

export async function expireOverdueJobs(deps: WorkerDeps): Promise<void> {
  const now = Date.now();
  for (const job of await deps.store.expireOverdue(now)) {
    emitFinished(deps, job, { status: 'expired', reason: 'deadline_exceeded' }, now);
  }
}

/** Worker entry point: consumes until aborted, sweeping overdue jobs while idle or busy. */
export async function runWorker(deps: WorkerDeps, options: { idleMs: number; signal: AbortSignal }): Promise<void> {
  assertSandboxProvider(deps.provider);
  const report = (error: unknown) => deps.onEvent({ type: 'worker_error', ...describeError(error) });
  const sweeper = setInterval(() => void expireOverdueJobs(deps).catch(report), options.idleMs);
  try {
    while (!options.signal.aborted) {
      try {
        const delivery = await deps.queue.receive();
        if (delivery) {
          await processDelivery(deps, delivery);
          continue;
        }
      } catch (error) {
        report(error);
      }
      await sleep(options.idleMs, undefined, { signal: options.signal }).catch(() => {});
    }
  } finally {
    clearInterval(sweeper);
  }
}
