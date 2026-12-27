import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClipApi, MAX_UPLOAD_GRANT_CACHE_ENTRIES } from '../api.js';
import { ProviderError, type ClipProvider, type CoachEvent } from '../ports.js';
import { publishOutbox } from '../publisher.js';
import { InMemoryQueue } from '../sandbox/queue.js';
import { InMemoryJobStore } from '../sandbox/store.js';
import { InMemoryClipUploads } from '../sandbox/uploads.js';
import type { ClipUploadGrant } from '../upload.js';
import { processDelivery } from '../worker.js';
import { adult, mock, NOW, provider, terms, usage } from './helpers.js';

const owner = { userId: 'user-1' };
const other = { userId: 'user-2' };
const file = { contentType: 'video/mp4', sizeBytes: 5_000 };
const measured = { ...file, method: 'PUT', durationMs: 3_000 };
const ttl = 1_000;

function setup(admissionTerms = terms({}, { monthlyAnalyses: 1 })) {
  const subject = structuredClone(adult);
  const uploads = new InMemoryClipUploads(ttl);
  const subjects = { subject: () => subject };
  const store = new InMemoryJobStore({ ...subjects, upload: uploads.upload.bind(uploads) });
  const api = createClipApi({ store, subjects, uploads, termsFor: () => admissionTerms });
  return { api, uploads, store, subject };
}

async function queuedClip(durationMs: number = measured.durationMs) {
  const context = setup();
  const { api, uploads, store } = context;
  const grant = await api.presign(owner, file, 'upload');
  if (!grant.ok) throw new Error(grant.code);
  expect(uploads.complete(grant.value.uploadUrl, { ...measured, durationMs }, NOW)).toBe(true);
  const admitted = await api.admit(owner, { uploadId: grant.value.id }, 'job');
  if (!admitted.ok) throw new Error(admitted.code);
  const queue = new InMemoryQueue({ maxReceiveCount: 3, visibilityTimeoutSeconds: 1 });
  await publishOutbox(store, queue);
  const delivery = await queue.receive();
  if (!delivery) throw new Error('no delivery');
  const events: CoachEvent[] = [];
  return {
    ...context,
    events,
    queue,
    jobId: admitted.value.jobId,
    run: (clipProvider: ClipProvider = mock) => processDelivery({
      store, queue, provider: clipProvider, workerId: 'worker', retryBackoffMs: 1_000, onEvent: (event) => events.push(event),
    }, delivery),
  };
}

beforeEach(() => vi.useFakeTimers({ now: NOW }));
afterEach(() => vi.useRealTimers());

describe('sandbox clip API', () => {
  it('issues an expiring PUT contract and admits only completed, owned uploads', async () => {
    const { api, uploads, store } = setup();
    const response = await api.presign(owner, file, 'upload');
    if (!response.ok) throw new Error(response.code);
    const { id, uploadUrl } = response.value;
    expect(response.value).toEqual({
      id: expect.stringMatching(/^[a-f0-9-]{36}$/), uploadUrl: expect.stringMatching(/^https:\/\/sandbox-uploads\.invalid\//),
      contentType: 'video/mp4', expiresAt: new Date(NOW + ttl).toISOString(),
    });
    const input = { uploadId: id };
    expect(await api.admit(owner, input, 'job')).toEqual({ ok: false, code: 'CLIP_UPLOAD_INCOMPLETE' });
    expect(uploads.complete(uploadUrl.split('?')[0]!, measured, NOW)).toBe(false);
    expect(uploads.complete(uploadUrl, { ...measured, method: 'POST' }, NOW)).toBe(false);
    expect(uploads.complete(uploadUrl, { ...measured, sizeBytes: 1 }, NOW)).toBe(false);
    expect(uploads.complete(uploadUrl, { ...measured, contentType: 'video/webm' }, NOW)).toBe(false);
    expect(uploads.complete(uploadUrl, measured, NOW)).toBe(true);
    expect(uploads.complete(uploadUrl, measured, NOW)).toBe(false);
    expect(await api.admit(other, input, 'job')).toEqual({ ok: false, code: 'CLIP_UPLOAD_NOT_FOUND' });
    expect(await api.admit(owner, { ...input, idempotencyKey: 'body' }, 'job')).toEqual({ ok: false, code: 'VALIDATION_ERROR' });
    expect(await api.admit(owner, { ...input, statedInjuries: [] }, 'job')).toEqual({ ok: false, code: 'VALIDATION_ERROR' });

    const admitted = await api.admit(owner, input, 'job');
    if (!admitted.ok) throw new Error(admitted.code);
    const { jobId } = admitted.value;
    expect(admitted).toEqual({ ok: true, value: { jobId: expect.stringMatching(/^[a-f0-9-]{36}$/) }, location: `/ai-coach/jobs/${jobId}` });
    expect(await api.admit(owner, input, 'job')).toEqual(admitted);
    expect(await api.admit(owner, input, 'different')).toEqual(admitted);
    expect(await api.poll(owner, jobId)).toEqual({ ok: true, value: {
      id: jobId, uploadId: id, status: 'queued', admittedAt: new Date(NOW).toISOString(),
      deadlineAt: new Date(NOW + 120_000).toISOString(), finishedAt: null, failureCode: null,
    } });
    expect(await api.feedback(owner, jobId)).toEqual({ ok: false, code: 'AI_COACH_FEEDBACK_UNAVAILABLE' });
    expect(await api.poll(other, jobId)).toEqual(await api.poll(other, 'missing'));
    expect(await api.feedback(other, jobId)).toEqual({ ok: false, code: 'AI_COACH_JOB_NOT_FOUND' });
    expect(await store.pendingOutbox()).toEqual([jobId]);
    const next = await api.presign(owner, file, 'next');
    if (!next.ok) throw new Error(next.code);
    expect(await api.admit(owner, { uploadId: next.value.id }, 'different')).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });
    expect(uploads.complete(next.value.uploadUrl, measured, NOW)).toBe(true);
    expect(await api.admit(owner, { uploadId: next.value.id }, 'next-job')).toEqual({ ok: false, code: 'RATE_LIMITED' });
    await store.deleteUserData(owner.userId, NOW);
    expect(await api.poll(owner, jobId)).toEqual({ ok: false, code: 'AI_COACH_JOB_NOT_FOUND' });
  });

  it.each([3, 500, 1099, 1100, 1101])('serves deterministic in-bounds HUD for a %i ms clip', async (durationMs) => {
    const first = await queuedClip(durationMs);
    const second = await queuedClip(durationMs);
    await first.run();
    await second.run();
    const feedback = await first.api.feedback(owner, first.jobId);
    const repeated = await second.api.feedback(owner, second.jobId);
    if (!feedback.ok || !repeated.ok) throw new Error('expected feedback on both runs');
    expect(feedback.value.result).toEqual(repeated.value.result);
    const stroke = feedback.value.result.strokes[0]!;
    for (const points of [stroke.phases, stroke.swingPath]) {
      expect(points).toHaveLength(3);
      expect(points.every(({ atMs }, i) => atMs >= 0 && atMs < durationMs && (!i || atMs > points[i - 1]!.atMs))).toBe(true);
    }
    expect(stroke.swingPath.every(({ x, y }) => x >= 0 && x <= 1 && y >= 0 && y <= 1)).toBe(true);
  });

  it('fails without publishing when the clip is too short to fit three ordered phases', async () => {
    const { api, jobId, run } = await queuedClip(2);
    await run();
    expect(await api.poll(owner, jobId)).toMatchObject({ ok: true, value: { status: 'failed' } });
    expect(await api.feedback(owner, jobId)).toEqual({ ok: false, code: 'AI_COACH_FEEDBACK_UNAVAILABLE' });
  });

  it.each([
    { outcome: 'provider success', analyzeClip: mock.analyze.bind(mock), cost: 40 },
    { outcome: 'malformed provider output', analyzeClip: async () => ({ result: '[', usage }), cost: 40 },
    { outcome: 'non-retryable provider error', analyzeClip: async () => { throw new ProviderError('fixture_error', false); }, cost: 100 },
    { outcome: 'retryable provider error', analyzeClip: async () => { throw new ProviderError('fixture_error', true); }, cost: 100 },
  ])('does not publish when video consent is withdrawn during the provider call: $outcome', async ({ analyzeClip, cost }) => {
    const { api, store, subject, jobId, run, events, queue } = await queuedClip();
    const analyze = vi.fn(async (input: Parameters<typeof mock.analyze>[0]) => {
      expect(await store.getForUser(jobId, owner.userId)).toMatchObject({ status: 'running', attempts: 1 });
      subject.consent.video = false;
      return analyzeClip(input);
    });
    await run(provider(analyze));
    expect(analyze).toHaveBeenCalledOnce();
    const job = await store.getForUser(jobId, owner.userId);
    expect(job).toMatchObject({ status: 'failed', failureReason: 'consent_withdrawn', attempts: 1, committedMicroUsd: cost });
    expect(job?.result).toBeUndefined();
    expect(await api.poll(owner, jobId)).toMatchObject({
      ok: true, value: { status: 'failed', failureCode: 'CONSENT_REVOKED' },
    });
    expect(await api.feedback(owner, jobId)).toEqual({ ok: false, code: 'CONSENT_REQUIRED' });
    expect(events.filter(({ type }) => type === 'job_finished')).toEqual([
      { type: 'job_finished', jobId, status: 'failed', reason: 'consent_withdrawn', latencyMs: 0 },
    ]);
    expect(await store.pendingOutbox()).toEqual([]);
    expect(queue.size).toBe(0);
  });

  it('requires consent covering a completed job before serving its feedback', async () => {
    const { api, subject, jobId, run } = await queuedClip();
    await run();
    expect(await api.feedback(owner, jobId)).toMatchObject({ ok: true });
    subject.consent.healthData = false;
    expect(await api.feedback(owner, jobId)).toEqual({ ok: false, code: 'CONSENT_REQUIRED' });
    subject.consent = { ...subject.consent, healthData: true, version: 'consent-v2' };
    expect(await api.feedback(owner, jobId)).toEqual({ ok: false, code: 'CONSENT_REQUIRED' });
  });

  it.each([
    [terms({}, { monthlySpendCapMicroUsd: 199 }), 'RATE_LIMITED'],
    [terms({ globalDailyCapMicroUsd: 199 }), 'AI_COACH_CAPACITY_UNAVAILABLE'],
    [terms({ globalMonthlyCapMicroUsd: 199 }), 'AI_COACH_CAPACITY_UNAVAILABLE'],
  ] as const)('maps spend limits for admission to %s / %s', async (admissionTerms, code) => {
    const { api, uploads } = setup(admissionTerms);
    const grant = await api.presign(owner, file, 'upload');
    if (!grant.ok) throw new Error(grant.code);
    expect(uploads.complete(grant.value.uploadUrl, measured, NOW)).toBe(true);
    expect(await api.admit(owner, { uploadId: grant.value.id }, 'job')).toEqual({ ok: false, code });
  });

  it('fails closed on invalid server terms in both API entry points', async () => {
    const { api, uploads } = setup(terms({ maxClipBytes: NaN }));
    const presign = vi.spyOn(uploads, 'presign');
    expect(await api.presign(owner, file, 'upload')).toEqual({ ok: false, code: 'CLIP_UPLOAD_UNAVAILABLE' });
    expect(presign).not.toHaveBeenCalled();
    expect(await api.admit(owner, { uploadId: '0bc41cb0-918c-4ef0-be4f-73fcac6e7d55' }, 'job'))
      .toEqual({ ok: false, code: 'AI_COACH_CAPACITY_UNAVAILABLE' });
  });

  it('reuses an upload grant only for the same account, key, and input before expiry', async () => {
    const { api, uploads } = setup();
    const presign = vi.spyOn(uploads, 'presign');
    const [first, retry] = await Promise.all([api.presign(owner, file, 'key'), api.presign(owner, file, 'key')]);
    expect(first.ok).toBe(true);
    expect(retry).toEqual(first);
    expect(presign).toHaveBeenCalledTimes(1);
    expect(await api.presign(other, file, 'key')).not.toEqual(first);
    expect(await api.presign(owner, { ...file, sizeBytes: 1 }, 'key')).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });
    vi.setSystemTime(NOW + ttl);
    expect(await api.presign(owner, file, 'key')).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });
    expect((await api.presign(owner, file, 'new-key')).ok).toBe(true);
  });

  it('bounds active grants without evicting live replays and frees slots at expiry', async () => {
    const { api, uploads } = setup();
    const presign = vi.spyOn(uploads, 'presign');
    const grants = await Promise.all(Array.from({ length: MAX_UPLOAD_GRANT_CACHE_ENTRIES }, (_, i) =>
      api.presign(owner, file, `key-${i}`)));
    expect(grants.every(({ ok }) => ok)).toBe(true);
    expect(await api.presign(owner, file, 'overflow')).toEqual({ ok: false, code: 'CLIP_UPLOAD_UNAVAILABLE' });
    expect(await api.presign(owner, file, 'key-0')).toEqual(grants[0]);
    expect(presign).toHaveBeenCalledTimes(MAX_UPLOAD_GRANT_CACHE_ENTRIES);

    await vi.advanceTimersByTimeAsync(ttl);
    const first = grants[0]!;
    if (!first.ok) throw new Error(first.code);
    expect(await uploads.upload(first.value.id)).toBeUndefined();
    vi.setSystemTime(NOW);
    expect(await api.presign(owner, file, 'key-0')).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });
    expect((await api.presign(owner, file, 'overflow')).ok).toBe(true);
    await vi.advanceTimersByTimeAsync(ttl);
    expect((await api.presign(owner, file, 'key-0')).ok).toBe(true);
  });

  it.each([
    { url: 'http://attacker' },
    { url: 'https://sandbox-uploads.invalid.attacker.invalid/clips/file' },
    { expiresAt: NOW + 7 * 86_400_000 },
    { expiresAt: NOW },
    { method: 'POST' },
    { headers: { 'Content-Type': 'video/webm', 'Content-Length': '5000' } },
    { headers: { 'Content-Type': 'video/mp4', 'Content-Length': '1' } },
  ])('does not forward invalid signer grants: %j', async (override) => {
    const { api, uploads } = setup();
    const presign = uploads.presign.bind(uploads);
    vi.spyOn(uploads, 'presign').mockImplementation(async (...args) => ({
      ...await presign(...args), ...override,
    }) as ClipUploadGrant);
    expect(await api.presign(owner, file, 'key')).toEqual({ ok: false, code: 'CLIP_UPLOAD_UNAVAILABLE' });
  });

  it('rejects unauthenticated, invalid, over-limit, expired and unconsented requests', async () => {
    const { api, uploads, subject } = setup();
    const auth = { ok: false, code: 'UNAUTHENTICATED' };
    expect(await api.presign(null, file, 'key')).toEqual(auth);
    expect(await api.admit(null, {}, 'key')).toEqual(auth);
    expect(await api.poll(null, 'job-1')).toEqual(auth);
    expect(await api.presign(owner, { ...file, ownerUserId: other.userId }, 'key')).toEqual({ ok: false, code: 'VALIDATION_ERROR' });
    expect(await api.presign(owner, { ...file, contentType: 'text/plain' }, 'key')).toEqual({ ok: false, code: 'VALIDATION_ERROR' });
    const presign = vi.spyOn(uploads, 'presign');
    expect(await api.presign(owner, { ...file, sizeBytes: 10_001 }, 'key')).toEqual({ ok: false, code: 'CLIP_INVALID' });
    expect(presign).not.toHaveBeenCalled();
    const grant = await api.presign(owner, file, 'key');
    if (!grant.ok) throw new Error(grant.code);
    expect(uploads.complete(grant.value.uploadUrl, measured, Date.parse(grant.value.expiresAt))).toBe(false);
    expect(uploads.complete(grant.value.uploadUrl, { ...measured, durationMs: 10_001 }, NOW)).toBe(true);
    expect(await api.admit(owner, { uploadId: grant.value.id }, 'key')).toEqual({ ok: false, code: 'CLIP_INVALID' });
    subject.consent.healthData = false;
    expect(await api.presign(owner, file, 'key')).toEqual({ ok: false, code: 'FORBIDDEN' });
  });
});
