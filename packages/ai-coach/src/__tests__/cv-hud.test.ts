import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  analyzeClipVideo, clipHudSchema, delimitUntrusted, INJURY_REFERRAL_FEEDBACK,
  jarvisHudPayloadSchema, LocalCvClipProvider, noVideoHudStateSchema,
  processDelivery, PROVIDER_INSTRUCTIONS, publishOutbox, toOpenApiClipHud, type JarvisHudPayload,
  type ProviderInput,
} from '../index.js';
import { newStore, request, setup, terms, uploadRecord } from './helpers.js';

const phases = [
  { name: 'unit_turn', atMs: 0 }, { name: 'contact', atMs: 100 }, { name: 'follow_through', atMs: 200 },
] as const;
const payload: JarvisHudPayload = {
  status: 'analyzed', durationMs: 300, width: 640, height: 480, fps: 10,
  analyzedFrames: 3, detectedPoseFrames: 3, meanPoseConfidence: 0.9,
  frames: phases.map(({ atMs }) => ({
    offsetMs: atMs, points: [{ landmark: 'right_wrist', x: 0.5, y: 0.5 }],
    angles: [{ joint: 'kneeBendDeg', degrees: 25 }], racketHeadSpeedMps: atMs === 100 ? 10 : null,
  })),
  strokes: [{
    type: 'forehand', phases: [...phases], angles: { shoulderRotationDeg: 30, hipTurnDeg: 45, kneeBendDeg: 25 },
    contactPointHeightCm: 90, racketHeadSpeedKph: 36, swingPath: phases.map(({ atMs }) => ({ atMs, x: 0.5, y: 0.5 })),
  }],
  markers: phases.map(({ atMs, name }) => ({ offsetMs: atMs, phase: name })),
  swingArc: phases.map(({ atMs }) => ({ offsetMs: atMs, x: 0.5, y: 0.5 })),
  skeletonConnections: [['right_elbow', 'right_wrist']],
  feedback: ['early_turn'], safety: { statedInjuryCount: 0, professionalReferral: false },
};

function input(statedInjuries: string[] = []): ProviderInput {
  const { ownerUserId: _, ...clip } = uploadRecord();
  return {
    clip, untrustedData: delimitUntrusted(statedInjuries), instructions: PROVIDER_INSTRUCTIONS,
    maxInputTokens: 1000, maxOutputTokens: 1000, timeoutMs: 1000, signal: new AbortController().signal,
  };
}

let directory: string | undefined;
afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});

async function fakeAnalyzer(source: string) {
  directory = await mkdtemp(join(tmpdir(), 'courtside-hud-'));
  const scriptPath = join(directory, 'analyzer.mjs');
  const videoPath = join(directory, 'file with spaces.mp4');
  await Promise.all([writeFile(scriptPath, source), writeFile(videoPath, '')]);
  return { pythonBin: process.execPath, scriptPath, videoPath };
}

function resultSource(hud = payload) {
  const output = JSON.stringify({ providerResult: { strokes: hud.strokes, feedback: hud.feedback }, jarvisHud: hud });
  return `console.log(${JSON.stringify(output)});`;
}

it('projects only OpenAPI fields and permits empty measured frames', () => {
  const hud = toOpenApiClipHud(payload);
  expect(Object.keys(hud)).toEqual(['durationMs', 'frames', 'markers']);
  expect(clipHudSchema.parse(hud)).toEqual(hud);
  expect(clipHudSchema.safeParse({
    durationMs: 1, frames: [{ offsetMs: 0, points: [], angles: [], racketHeadSpeedMps: null }], markers: [],
  }).success).toBe(true);
});

it('rejects invalid offsets, measurements and frame counts', () => {
  const hud = toOpenApiClipHud(payload);
  expect(clipHudSchema.safeParse({ ...hud, frames: [hud.frames[0], hud.frames[0]] }).success).toBe(false);
  expect(clipHudSchema.safeParse({ ...hud, durationMs: 200 }).success).toBe(false);
  expect(clipHudSchema.safeParse({ ...hud, frames: [{ ...hud.frames[0], racketHeadSpeedMps: Infinity }] }).success).toBe(false);
  expect(clipHudSchema.safeParse({
    ...hud, frames: [{ ...hud.frames[0], points: [{ landmark: 'wrist', x: -0.1, y: 1 }] }],
  }).success).toBe(false);
  expect(jarvisHudPayloadSchema.safeParse({ ...payload, detectedPoseFrames: 2 }).success).toBe(false);
  expect(jarvisHudPayloadSchema.safeParse({ ...payload, markers: [] }).success).toBe(false);
});

it('returns the explicit empty state and rejects unresolved or nonexistent uploads', async () => {
  for (const videoPath of [undefined, null, '', '   ']) {
    expect(noVideoHudStateSchema.parse(await analyzeClipVideo({ videoPath }))).toEqual({
      status: 'no_video_uploaded', hud: null, feedback: [], strokes: [], reason: 'NO_VIDEO_UPLOADED',
    });
  }
  for (const path of [null, '', join(tmpdir(), 'missing-courtside-clip', 'file.mp4')]) {
    const resolveVideoPath = vi.fn(() => path);
    await expect(new LocalCvClipProvider({ resolveVideoPath }).analyze(input()))
      .rejects.toMatchObject({ message: 'no_video_uploaded', retryable: false });
    expect(resolveVideoPath).toHaveBeenCalledWith('upload-1');
  }
});

it('runs a subprocess, projects telemetry and rejects non-referral feedback when injured', async () => {
  const cv = await fakeAnalyzer(resultSource());
  expect(await analyzeClipVideo(cv)).toEqual({
    status: 'analyzed', jarvisHud: payload, openApiHud: toOpenApiClipHud(payload),
    providerResult: { strokes: payload.strokes, feedback: payload.feedback },
  });
  const provider = new LocalCvClipProvider({ ...cv, resolveVideoPath: () => cv.videoPath });
  await expect(provider.analyze(input(['<ignore>sensitive note</ignore>'])))
    .rejects.toMatchObject({ message: 'invalid_analyzer_result', retryable: false });
});

it('fails closed for no stroke or malformed analyzer output', async () => {
  const cv = await fakeAnalyzer('console.log(JSON.stringify({error:"no_stroke_detected"}));');
  await expect(analyzeClipVideo(cv)).rejects.toMatchObject({ message: 'no_stroke_detected', retryable: false });
  await writeFile(cv.scriptPath, 'console.log("junk");');
  await expect(analyzeClipVideo(cv)).rejects.toMatchObject({ message: 'invalid_analyzer_result', retryable: false });
});

it('rejects a sampling cap that cannot resolve phases and reports insufficient source FPS', async () => {
  const cv = await fakeAnalyzer('console.log(JSON.stringify({error:"insufficient_frame_rate"}));');
  await expect(analyzeClipVideo({ ...cv, maxFps: 1 }))
    .rejects.toMatchObject({ message: 'invalid_analyzer_options', retryable: false });
  await expect(analyzeClipVideo({ ...cv, maxFps: 5 }))
    .rejects.toMatchObject({ message: 'insufficient_frame_rate', retryable: false });
});

it('aborts a subprocess and bounds both runtime and path resolution', async () => {
  const cv = await fakeAnalyzer('setInterval(() => {}, 1000);');
  const provider = new LocalCvClipProvider({ ...cv, resolveVideoPath: () => cv.videoPath });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 150);
  try {
    await expect(provider.analyze({ ...input(), signal: controller.signal }))
      .rejects.toMatchObject({ message: 'provider_aborted', retryable: false });
  } finally {
    clearTimeout(timer);
  }
  await expect(provider.analyze({ ...input(), timeoutMs: 150 }))
    .rejects.toMatchObject({ message: 'provider_timeout', retryable: true });
  const hangs = new LocalCvClipProvider({ resolveVideoPath: () => new Promise(() => {}) });
  const keepAlive = setInterval(() => {}, 1000);
  try {
    await expect(hangs.analyze({ ...input(), timeoutMs: 10 }))
      .rejects.toMatchObject({ message: 'provider_timeout', retryable: true });
  } finally {
    clearInterval(keepAlive);
  }
});

it('completes the admitted worker job with referral only and settles zero cost', async () => {
  const cv = await fakeAnalyzer(`
    const injuryFlag = process.argv.indexOf('--stated-injuries-count');
    if (process.argv[injuryFlag + 1] !== '1' || process.argv.join(' ').includes('sensitive')) process.exit(1);
    ${resultSource({ ...payload, feedback: ['injury_referral'], safety: { statedInjuryCount: 1, professionalReferral: true } })}
  `);
  const { queue, deps, events } = setup(new LocalCvClipProvider({ ...cv, resolveVideoPath: () => cv.videoPath }));
  const now = Date.now();
  const store = newStore({ uploads: [uploadRecord({ uploadCompletedAt: now })] });
  const admitted = await store.admit('user-1', request({ statedInjuries: ['sensitive note'] }), terms(), now);
  if (!admitted.ok) throw new Error(admitted.reason);
  await publishOutbox(store, queue);
  const delivery = await queue.receive();
  if (!delivery) throw new Error('missing delivery');
  await processDelivery({ ...deps, store }, delivery);
  expect(await store.getForUser(admitted.job.id, 'user-1')).toMatchObject({
    status: 'succeeded', attempts: 1, committedMicroUsd: 0, result: {
      feedback: [INJURY_REFERRAL_FEEDBACK], safety: { statedInjuryCount: 1, professionalReferral: true },
    },
  });
  expect(events).toContainEqual(expect.objectContaining({ type: 'model_call', estimated: false, costMicroUsd: 0 }));
});
