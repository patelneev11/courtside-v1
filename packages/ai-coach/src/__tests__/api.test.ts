import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClipApi } from '../api.js';
import { InMemoryJobStore } from '../sandbox/store.js';
import { InMemoryClipUploads } from '../sandbox/uploads.js';
import type { ClipUploadGrant } from '../upload.js';
import { adult, NOW, request, terms } from './helpers.js';

const owner = { userId: 'user-1' };
const other = { userId: 'user-2' };
const file = { contentType: 'video/mp4', sizeBytes: 5_000 };
const measured = { ...file, method: 'PUT', durationMs: 3_000 };
const ttl = 1_000;

function setup() {
  const subject = structuredClone(adult);
  const uploads = new InMemoryClipUploads(ttl);
  const subjects = { subject: () => subject };
  const store = new InMemoryJobStore({ ...subjects, upload: uploads.upload.bind(uploads) });
  const api = createClipApi({ store, subjects, uploads, termsFor: () => terms({}, { monthlyAnalyses: 1 }) });
  return { api, uploads, store, subject };
}

beforeEach(() => vi.useFakeTimers({ now: NOW }));
afterEach(() => vi.useRealTimers());

describe('sandbox clip API', () => {
  it('issues an expiring PUT contract and admits only completed, owned uploads', async () => {
    const { api, uploads, store } = setup();
    const response = await api.presign(owner, file);
    expect(response).toMatchObject({
      status: 201,
      body: {
        method: 'PUT', url: expect.stringMatching(/^https:\/\/sandbox-uploads\.invalid\//),
        headers: { 'Content-Type': 'video/mp4', 'Content-Length': '5000' }, expiresAt: NOW + ttl,
      },
    });
    const grant = response.body as ClipUploadGrant;
    const input = request({ uploadId: grant.uploadId });

    expect(await api.admit(owner, input)).toMatchObject({ status: 404, body: { reason: 'upload_not_found' } });
    expect(uploads.complete(grant.url.split('?')[0]!, measured, NOW)).toBe(false);
    expect(uploads.complete(grant.url, { ...measured, method: 'POST' }, NOW)).toBe(false);
    expect(uploads.complete(grant.url, { ...measured, sizeBytes: 1 }, NOW)).toBe(false);
    expect(uploads.complete(grant.url, { ...measured, contentType: 'video/webm' }, NOW)).toBe(false);
    expect(uploads.complete(grant.url, measured, NOW)).toBe(true);
    expect(uploads.complete(grant.url, measured, NOW)).toBe(false);
    expect(await api.admit(other, input)).toEqual({ status: 404, body: { reason: 'upload_not_found' } });

    const admitted = await api.admit(owner, input);
    const body = { jobId: 'job-1', status: 'queued', admittedAt: NOW, deadlineAt: NOW + 120_000 };
    expect(admitted).toEqual({ status: 202, body });
    expect(await api.admit(owner, input)).toEqual({ status: 200, body });
    expect(await api.admit(owner, { ...input, idempotencyKey: 'different' }))
      .toEqual({ status: 429, body: { reason: 'quota_exhausted' } });
    expect(await api.poll(owner, body.jobId)).toEqual({ status: 200, body });
    expect(await api.poll(other, body.jobId)).toEqual(await api.poll(other, 'missing'));
    expect(await store.pendingOutbox()).toEqual([body.jobId]);
    await store.deleteUserData(owner.userId, NOW);
    expect(await api.poll(owner, body.jobId)).toEqual({ status: 404, body: { reason: 'job_not_found' } });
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
    expect(await api.presign(owner, file)).toEqual({ status: 502, body: { reason: 'invalid_upload_grant' } });
  });

  it('rejects unauthenticated, invalid, over-limit, expired and unconsented requests', async () => {
    const { api, uploads, subject } = setup();
    expect(await api.presign(null, file)).toMatchObject({ status: 401 });
    expect(await api.admit(null, request())).toMatchObject({ status: 401 });
    expect(await api.poll(null, 'job-1')).toMatchObject({ status: 401 });
    expect(await api.presign(owner, { ...file, ownerUserId: other.userId })).toMatchObject({ status: 400 });
    expect(await api.presign(owner, { ...file, contentType: 'text/plain' })).toMatchObject({ status: 400 });
    expect(await api.presign(owner, { ...file, sizeBytes: 10_001 })).toMatchObject({ status: 413 });
    const { body } = await api.presign(owner, file);
    const { url, expiresAt } = body as ClipUploadGrant;
    expect(uploads.complete(url, measured, expiresAt)).toBe(false);
    subject.consent.healthData = false;
    expect(await api.presign(owner, file)).toEqual({ status: 403, body: { reason: 'consent_required' } });
  });
});
