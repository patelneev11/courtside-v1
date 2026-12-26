import { describe, expect, it } from 'vitest';
import type { UploadRecord } from '../records.js';
import { queueMessageSchema } from '../schema.js';
import { adult, newStore, NOW, request, terms, uploadRecord } from './helpers.js';

describe('admission', () => {
  it('admits with a 120 s deadline, worst-case reservation and outbox entry', async () => {
    const store = newStore();
    const outcome = await store.admit('user-1', request(), terms(), NOW);

    expect(outcome).toMatchObject({
      ok: true,
      duplicate: false,
      job: { status: 'queued', deadlineAt: NOW + 120_000, reservedMicroUsd: 200 },
    });
    expect(await store.pendingOutbox()).toEqual(['job-1']);
  });

  it('returns the same job for a repeated idempotency key without charging quota again', async () => {
    const store = newStore();
    const allowance = terms({}, { monthlyAnalyses: 1 });
    await store.admit('user-1', request(), allowance, NOW);

    expect(await store.admit('user-1', request(), allowance, NOW)).toMatchObject({ ok: true, duplicate: true, job: { id: 'job-1' } });
    expect(await store.admit('user-2', request({ uploadId: 'upload-2' }), allowance, NOW)).toMatchObject({ job: { id: 'job-2' } });
  });

  it.each([
    ['invalid_request', request({ channel: 'sms' })],
    ['invalid_request', request({ userId: 'user-2' })],
    ['invalid_request', request({ clip: { uploadId: 'upload-1', durationMs: 1 } })],
    ['invalid_request', request({ durationMs: 1 })],
    ['upload_not_found', request({ uploadId: 'upload-2' })],
    ['upload_not_found', request({ uploadId: 'missing' })],
    ['invalid_request', request({ statedInjuries: Array(11).fill('sore knee') })],
    ['input_too_long', request({ statedInjuries: Array(10).fill('x'.repeat(101)) })],
    ['input_too_long', request({ statedInjuries: ['é'.repeat(500), 'é'.repeat(1)] })],
  ])('rejects with %s', async (reason, input) => {
    expect(await newStore().admit('user-1', input, terms(), NOW)).toEqual({ ok: false, reason });
  });

  it.each<[string, Partial<UploadRecord>]>([
    ['upload_incomplete', { uploadCompletedAt: NOW + 1 }],
    ['clip_too_large', { sizeBytes: 10_001 }],
    ['clip_too_long', { durationMs: 10_001 }],
    ['invalid_upload', { durationMs: 0 }],
    ['invalid_upload', { sizeBytes: NaN }],
  ])('rejects with %s from the server upload record', async (reason, record) => {
    const store = newStore({ uploads: [uploadRecord(record)] });

    expect(await store.admit('user-1', request(), terms(), NOW)).toEqual({ ok: false, reason });
    expect(await store.pendingOutbox()).toEqual([]);
  });

  it('takes the owner and clip metadata from server records and records the consent version', async () => {
    const outcome = await newStore().admit('user-1', request(), terms(), NOW);
    const { ownerUserId: _, ...clip } = uploadRecord();

    expect(outcome).toMatchObject({ ok: true, job: { userId: 'user-1', consentVersion: 'consent-v1' } });
    expect(outcome.ok && outcome.job.clip).toEqual(clip);
  });

  it.each<[string, string, unknown]>([
    ['age_unverified', 'there is no record', null],
    ['age_unverified', 'age is missing', { ...adult, ageYears: undefined }],
    ['consent_required', 'consent is missing', { ...adult, consent: undefined }],
    ['consent_required', 'health consent is refused', { ...adult, consent: { ...adult.consent, healthData: false } }],
    ['consent_required', 'video consent is refused', { ...adult, consent: { ...adult.consent, video: false } }],
    ['consent_required', 'the consent version is empty', { ...adult, consent: { ...adult.consent, version: '' } }],
    ['parental_consent_required', 'a 12-year-old has none', { ...adult, ageYears: 12 }],
  ])('rejects with %s when %s', async (reason, _, subject) => {
    const store = newStore({ subject });

    expect(await store.admit('user-1', request(), terms(), NOW)).toEqual({ ok: false, reason });
    expect(await store.pendingOutbox()).toEqual([]);
  });

  it.each([
    { ...adult, ageYears: 12, verifiedParentalConsent: true },
    { ...adult, ageYears: 13 },
  ])('admits age $ageYears with the consent it needs', async (subject) => {
    expect(await newStore({ subject }).admit('user-1', request(), terms(), NOW)).toMatchObject({ ok: true });
  });

  it('rejects a replay after consent is withdrawn', async () => {
    const subject = structuredClone(adult);
    const store = newStore({ subject });
    await store.admit('user-1', request(), terms(), NOW);
    subject.consent.healthData = false;

    expect(await store.admit('user-1', request(), terms(), NOW)).toEqual({ ok: false, reason: 'consent_required' });
  });

  it.each([
    ['quota_exhausted', terms({}, { monthlyAnalyses: 1 })],
    ['user_spend_cap', terms({}, { monthlySpendCapMicroUsd: 399 })],
    ['global_daily_cap', terms({ globalDailyCapMicroUsd: 399 })],
    ['global_monthly_cap', terms({ globalMonthlyCapMicroUsd: 399 })],
  ])('stops at %s', async (reason, capped) => {
    const store = newStore();
    await store.admit('user-1', request(), capped, NOW);

    expect(await store.admit('user-1', request({ idempotencyKey: 'key-2', uploadId: 'upload-3' }), capped, NOW)).toEqual({ ok: false, reason });
  });

  it('allows only one of two concurrent admissions into the last slot', async () => {
    const store = newStore();
    const last = terms({}, { monthlyAnalyses: 1 });
    const outcomes = await Promise.all([
      store.admit('user-1', request(), last, NOW),
      store.admit('user-1', request({ idempotencyKey: 'key-2', uploadId: 'upload-3' }), last, NOW),
    ]);

    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
  });

  it('resets daily and monthly capacity on UTC boundaries', async () => {
    const store = newStore();
    const capped = terms({ globalDailyCapMicroUsd: 200 }, { monthlyAnalyses: 2 });
    await store.admit('user-1', request(), capped, NOW);

    expect(await store.admit('user-1', request({ idempotencyKey: 'k2', uploadId: 'upload-3' }), capped, NOW + 86_400_000)).toMatchObject({ ok: true });
    expect(await store.admit('user-1', request({ idempotencyKey: 'k3', uploadId: 'upload-4' }), capped, Date.UTC(2030, 1, 1))).toMatchObject({ ok: true });
  });

  it.each([
    ['global_daily_cap', Date.UTC(2030, 0, 16), terms({ globalDailyCapMicroUsd: 250 })],
    ['global_monthly_cap', Date.UTC(2030, 1, 1), terms({ globalMonthlyCapMicroUsd: 250 })],
    ['user_spend_cap', Date.UTC(2030, 1, 1), terms({}, { monthlySpendCapMicroUsd: 250 })],
  ])('counts an overnight call against %s of the day it was made', async (reason, midnight, capped) => {
    const store = newStore();
    const before = midnight - 1_000;
    await store.admit('user-1', request(), capped, before);
    await store.claim('job-1', 'worker-1', midnight, 1_000);
    await store.startAttempt('job-1', 'worker-1', midnight);
    await store.settleCall('job-1', 'worker-1', 1, 80, midnight);
    await store.finish('job-1', 'worker-1', { status: 'failed', reason: 'provider_error' }, midnight);
    const next = request({ idempotencyKey: 'key-2', uploadId: 'upload-3' });

    expect(await store.admit('user-1', next, capped, midnight + 1)).toEqual({ ok: false, reason });
  });

  it('holds the unused reservation of a live job across midnight', async () => {
    const store = newStore();
    const capped = terms({ globalDailyCapMicroUsd: 399 });
    const midnight = Date.UTC(2030, 0, 16);
    await store.admit('user-1', request(), capped, midnight - 1_000);
    const next = request({ idempotencyKey: 'key-2', uploadId: 'upload-3' });

    expect(await store.admit('user-1', next, capped, midnight)).toEqual({ ok: false, reason: 'global_daily_cap' });
    expect(await store.admit('user-1', next, capped, midnight + 120_000)).toMatchObject({ ok: true });
  });

  it('keeps queue messages to the job ID only', () => {
    expect(queueMessageSchema.safeParse({ jobId: 'job-1' }).success).toBe(true);
    expect(queueMessageSchema.safeParse({ jobId: 'job-1', prompt: 'hi' }).success).toBe(false);
  });

  it('hides jobs from other users', async () => {
    const store = newStore();
    await store.admit('user-1', request(), terms(), NOW);

    expect(await store.getForUser('job-1', 'user-2')).toBeUndefined();
    expect(await store.getForUser('job-1', 'user-1')).toMatchObject({ id: 'job-1' });
  });
});
