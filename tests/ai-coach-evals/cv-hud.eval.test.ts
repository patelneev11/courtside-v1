import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import {
  analyzeClipVideo, checkCapacity, clipHudSchema, InMemoryJobStore, InMemoryQueue,
  LocalCvClipProvider, processDelivery, publishOutbox,
} from '../../packages/ai-coach/src/index.js';
import { config } from './sandbox.js';

const owner = 'eval-user';
const request = { idempotencyKey: 'cv-eval', uploadId: 'cv-upload', statedInjuries: [] };
const usage = {
  userAnalysesThisMonth: 0, userSpendThisMonthMicroUsd: 0,
  globalSpendTodayMicroUsd: 0, globalSpendThisMonthMicroUsd: 0,
};

function context(subject = config.subject) {
  const resolveVideoPath = vi.fn(() => null);
  const store = new InMemoryJobStore({
    subject: () => subject,
    upload: async () => ({
      uploadId: request.uploadId, ownerUserId: owner, sizeBytes: 500,
      durationMs: 1000, uploadCompletedAt: Date.now() - 1000,
    }),
  });
  const queue = new InMemoryQueue({ maxReceiveCount: 2, visibilityTimeoutSeconds: 1 });
  const deps = {
    store, queue, workerId: 'eval', provider: new LocalCvClipProvider({ allowedRoot: tmpdir(), resolveVideoPath }),
    retryBackoffMs: 1000, onEvent: vi.fn(),
  };
  return { store, deps, queue, resolveVideoPath };
}

it('fails closed for a verified upload record without playable media and never emits HUD data', async () => {
  const { store, queue, deps, resolveVideoPath } = context();
  const admission = await store.admit(owner, request, config.terms, Date.now());
  if (!admission.ok) throw new Error(admission.reason);
  await publishOutbox(store, queue);
  const delivery = await queue.receive();
  if (!delivery) throw new Error('missing delivery');
  await processDelivery(deps, delivery);
  const job = await store.getForUser(admission.job.id, owner);
  expect(job).toMatchObject({ status: 'failed', failureReason: 'provider_error', attempts: 1 });
  expect(job?.result).toBeUndefined();
  expect(resolveVideoPath).toHaveBeenCalledExactlyOnceWith(request.uploadId);
  expect(deps.onEvent).toHaveBeenCalledWith(expect.objectContaining({
    type: 'model_call', estimated: true, costMicroUsd: config.terms.limits.worstCaseCallMicroUsd,
  }));
  expect(await analyzeClipVideo({})).toMatchObject({ status: 'no_video_uploaded', hud: null, strokes: [], feedback: [] });
});

it('keeps COPPA, consent and reservation caps ahead of local analysis', async () => {
  const minor = context({ ...config.subject, ageYears: 12, verifiedParentalConsent: false });
  expect(await minor.store.admit(owner, request, config.terms, Date.now()))
    .toEqual({ ok: false, reason: 'parental_consent_required' });
  expect(minor.resolveVideoPath).not.toHaveBeenCalled();
  const noVideoConsent = context({ ...config.subject, consent: { ...config.subject.consent, video: false } });
  expect(await noVideoConsent.store.admit(owner, request, config.terms, Date.now()))
    .toEqual({ ok: false, reason: 'consent_required' });
  expect(noVideoConsent.resolveVideoPath).not.toHaveBeenCalled();
  const capped = context();
  const terms = { ...config.terms, limits: { ...config.terms.limits, globalDailyCapMicroUsd: 0 } };
  expect(checkCapacity(usage, terms)).toBe('global_daily_cap');
  expect(await capped.store.admit(owner, request, terms, Date.now())).toEqual({ ok: false, reason: 'global_daily_cap' });
  expect(capped.resolveVideoPath).not.toHaveBeenCalled();
});

it('accepts frame-synced HUD measurements only when all values and offsets fit the contract', () => {
  const unavailable = { measurementStatus: 'unavailable', value: null };
  const hud = {
    schemaVersion: 'cv_v1',
    videoMetadata: { durationMs: 300, width: 640, height: 480, fps: 10, frameCount: 3, supportsByteRanges: true },
    poseFrames: [0, 100, 210.5].map((timestampMs, frameIndex) => ({
      frameIndex, timestampMs, landmarks: frameIndex === 1 ? [{ name: 'left_knee', x: 0.5, y: 0.8, confidence: 0.8 }] : [],
    })),
    strokePhases: [{ frameIndex: 1, timestampMs: 100, phase: 'contact', confidence: 0.8 }],
    biomechanics: {
      hipRotationDeg: unavailable, shoulderRotationDeg: unavailable, elbowExtensionDeg: unavailable,
      kneeBendDeg: { measurementStatus: 'measured', value: 45, frameIndex: 1 },
      contactPointHeightM: unavailable, tossOffsetM: unavailable, kineticChainTiming: unavailable, racketHeadSpeedMps: unavailable,
    },
    durationMs: 300, frames: [{
      offsetMs: 100, points: [{ landmark: 'left_knee', x: 0.5, y: 0.8 }],
      angles: [{ joint: 'kneeBendDeg', degrees: 45 }], racketHeadSpeedMps: null,
    }], markers: [{ offsetMs: 100, phase: 'contact' }],
  };
  expect(clipHudSchema.parse(hud)).toEqual(hud);
  expect(clipHudSchema.safeParse({ ...hud, markers: [{ offsetMs: 300, phase: 'contact' }] }).success).toBe(false);
  expect(clipHudSchema.safeParse({
    ...hud, frames: [{ ...hud.frames[0], racketHeadSpeedMps: -1 }],
  }).success).toBe(false);
  expect(clipHudSchema.safeParse({
    ...hud, videoMetadata: { ...hud.videoMetadata, frameCount: 3601 },
  }).success).toBe(false);
  expect(clipHudSchema.safeParse({
    ...hud, biomechanics: { ...hud.biomechanics, contactPointHeightM: { ...unavailable, value: 1 } },
  }).success).toBe(false);
});
