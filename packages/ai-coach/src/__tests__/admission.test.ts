import { describe, expect, it } from 'vitest';
import { InMemoryJobStore } from '../sandbox/store.js';
import { queueMessageSchema } from '../schema.js';
import { NOW, request, terms } from './helpers.js';

const clip = request().clip;

describe('admission', () => {
  it('admits with a 120 s deadline, worst-case reservation and outbox entry', async () => {
    const store = new InMemoryJobStore();
    const outcome = await store.admit(request(), terms(), NOW);

    expect(outcome).toMatchObject({
      ok: true,
      duplicate: false,
      job: { status: 'queued', deadlineAt: NOW + 120_000, reservedMicroUsd: 200 },
    });
    expect(await store.pendingOutbox()).toEqual(['job-1']);
  });

  it('returns the same job for a repeated idempotency key without charging quota again', async () => {
    const store = new InMemoryJobStore();
    const allowance = terms({}, { monthlyAnalyses: 1 });
    await store.admit(request(), allowance, NOW);

    expect(await store.admit(request(), allowance, NOW)).toMatchObject({ ok: true, duplicate: true, job: { id: 'job-1' } });
    expect(await store.admit(request({ userId: 'user-2' }), allowance, NOW)).toMatchObject({ job: { id: 'job-2' } });
  });

  it.each([
    ['invalid_request', request({ channel: 'sms' })],
    ['invalid_request', request({ clip: { ...clip, mediaUrl: 'https://example.test/a.mp4' } })],
    ['upload_incomplete', request({ clip: { ...clip, uploadCompletedAt: NOW + 1 } })],
    ['clip_too_large', request({ clip: { ...clip, sizeBytes: 10_001 } })],
    ['clip_too_long', request({ clip: { ...clip, durationMs: 10_001 } })],
    ['invalid_request', request({ statedInjuries: Array(11).fill('sore knee') })],
    ['input_too_long', request({ statedInjuries: Array(10).fill('x'.repeat(101)) })],
    ['input_too_long', request({ statedInjuries: ['é'.repeat(500), 'é'.repeat(1)] })],
  ])('rejects with %s', async (reason, input) => {
    expect(await new InMemoryJobStore().admit(input, terms(), NOW)).toEqual({ ok: false, reason });
  });

  it.each([
    ['quota_exhausted', terms({}, { monthlyAnalyses: 1 })],
    ['user_spend_cap', terms({}, { monthlySpendCapMicroUsd: 399 })],
    ['global_daily_cap', terms({ globalDailyCapMicroUsd: 399 })],
    ['global_monthly_cap', terms({ globalMonthlyCapMicroUsd: 399 })],
  ])('stops at %s', async (reason, capped) => {
    const store = new InMemoryJobStore();
    await store.admit(request(), capped, NOW);

    expect(await store.admit(request({ idempotencyKey: 'key-2' }), capped, NOW)).toEqual({ ok: false, reason });
  });

  it('allows only one of two concurrent admissions into the last slot', async () => {
    const store = new InMemoryJobStore();
    const last = terms({}, { monthlyAnalyses: 1 });
    const outcomes = await Promise.all([
      store.admit(request(), last, NOW),
      store.admit(request({ idempotencyKey: 'key-2' }), last, NOW),
    ]);

    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
  });

  it('resets daily and monthly capacity on UTC boundaries', async () => {
    const store = new InMemoryJobStore();
    const capped = terms({ globalDailyCapMicroUsd: 200 }, { monthlyAnalyses: 2 });
    await store.admit(request(), capped, NOW);

    expect(await store.admit(request({ idempotencyKey: 'k2' }), capped, NOW + 86_400_000)).toMatchObject({ ok: true });
    expect(await store.admit(request({ idempotencyKey: 'k3' }), capped, Date.UTC(2030, 1, 1))).toMatchObject({ ok: true });
  });

  it.each([
    ['global_daily_cap', Date.UTC(2030, 0, 16), terms({ globalDailyCapMicroUsd: 250 })],
    ['global_monthly_cap', Date.UTC(2030, 1, 1), terms({ globalMonthlyCapMicroUsd: 250 })],
    ['user_spend_cap', Date.UTC(2030, 1, 1), terms({}, { monthlySpendCapMicroUsd: 250 })],
  ])('counts an overnight call against %s of the day it was made', async (reason, midnight, capped) => {
    const store = new InMemoryJobStore();
    const before = midnight - 1_000;
    await store.admit(request({ clip: { ...clip, uploadCompletedAt: before } }), capped, before);
    await store.claim('job-1', 'worker-1', midnight, 1_000);
    await store.startAttempt('job-1', 'worker-1', midnight);
    await store.settleCall('job-1', 'worker-1', 1, 80, midnight);
    await store.finish('job-1', 'worker-1', { status: 'failed', reason: 'provider_error' }, midnight);
    const next = request({ idempotencyKey: 'key-2', clip: { ...clip, uploadCompletedAt: before } });

    expect(await store.admit(next, capped, midnight + 1)).toEqual({ ok: false, reason });
  });

  it('holds the unused reservation of a live job across midnight', async () => {
    const store = new InMemoryJobStore();
    const capped = terms({ globalDailyCapMicroUsd: 399 });
    const midnight = Date.UTC(2030, 0, 16);
    const early = { ...clip, uploadCompletedAt: midnight - 1_000 };
    await store.admit(request({ clip: early }), capped, midnight - 1_000);
    const next = request({ idempotencyKey: 'key-2', clip: early });

    expect(await store.admit(next, capped, midnight)).toEqual({ ok: false, reason: 'global_daily_cap' });
    expect(await store.admit(next, capped, midnight + 120_000)).toMatchObject({ ok: true });
  });

  it('keeps queue messages to the job ID only', () => {
    expect(queueMessageSchema.safeParse({ jobId: 'job-1' }).success).toBe(true);
    expect(queueMessageSchema.safeParse({ jobId: 'job-1', prompt: 'hi' }).success).toBe(false);
  });

  it('hides jobs from other users', async () => {
    const store = new InMemoryJobStore();
    await store.admit(request(), terms(), NOW);

    expect(await store.getForUser('job-1', 'user-2')).toBeUndefined();
    expect(await store.getForUser('job-1', 'user-1')).toMatchObject({ id: 'job-1' });
  });
});
