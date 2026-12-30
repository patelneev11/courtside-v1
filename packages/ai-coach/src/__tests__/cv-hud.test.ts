import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  analyzeClipVideo, clipHudSchema, createClipApi, delimitUntrusted, InMemoryClipUploads, INJURY_REFERRAL_FEEDBACK,
  jarvisHudPayloadSchema, LocalCvClipProvider, noVideoHudStateSchema,
  MAX_PROVIDER_RESULT_BYTES, processDelivery, PROVIDER_INSTRUCTIONS, publishOutbox, toOpenApiClipHud, type JarvisHudPayload,
  type ProviderInput,
} from '../index.js';
import { adult, newStore, request, setup, terms, uploadRecord } from './helpers.js';
import { cocoLandmarkSchema } from '../cv-hud-contract.js';

const phases = [
  { name: 'unit_turn', atMs: 0 }, { name: 'contact', atMs: 100 }, { name: 'follow_through', atMs: 200 },
] as const;
const unavailable = { measurementStatus: 'unavailable', value: null } as const;
const payload: JarvisHudPayload = {
  status: 'analyzed', durationMs: 300, width: 640, height: 480, fps: 10,
  analyzedFrames: 3, detectedPoseFrames: 2, meanPoseConfidence: 0.9,
  schemaVersion: 'cv_v1',
  videoMetadata: { durationMs: 300, width: 640, height: 480, fps: 10, frameCount: 3, supportsByteRanges: true },
  poseFrames: phases.map(({ atMs }, frameIndex) => ({
    frameIndex, timestampMs: atMs, landmarks: frameIndex === 2 ? [] : [{ name: 'right_wrist', x: 0.5, y: 0.5, confidence: 0.9 }],
  })),
  strokePhases: phases.map(({ atMs, name }, frameIndex) => ({ frameIndex, timestampMs: atMs, phase: name, confidence: 0.9 })),
  biomechanics: {
    hipRotationDeg: unavailable, shoulderRotationDeg: unavailable, kneeBendDeg: unavailable, elbowExtensionDeg: unavailable,
    contactPointHeightM: unavailable, tossOffsetM: unavailable, kineticChainTiming: unavailable, racketHeadSpeedMps: unavailable,
  },
  frames: phases.map(({ atMs }) => ({
    offsetMs: atMs, points: atMs === 200 ? [] : [{ landmark: 'right_wrist', x: 0.5, y: 0.5 }],
    angles: [{ joint: 'kneeBendDeg', degrees: 25 }], racketHeadSpeedMps: null,
  })),
  strokes: [{
    type: 'forehand', phases: [...phases], angles: { shoulderRotationDeg: 30, hipTurnDeg: 45, kneeBendDeg: 25 },
    swingPath: phases.map(({ atMs }) => ({ atMs, x: 0.5, y: 0.5 })),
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
  await Promise.all([writeFile(scriptPath, source), writeFile(videoPath, '\x00\x00\x00\x0cftypisom')]);
  const contentType = 'video/mp4';
  return { pythonBin: process.execPath, scriptPath, videoPath, allowedRoot: directory, contentType,
    resolveVideoPath: () => ({ path: videoPath, contentType }) };
}

function resultSource(hud = payload) {
  const output = JSON.stringify({ jarvisHud: hud });
  return `console.log(${JSON.stringify(output)});`;
}

it('projects only OpenAPI fields and permits empty measured frames', () => {
  const hud = toOpenApiClipHud(payload);
  expect(Object.keys(hud)).toEqual([
    'durationMs', 'frames', 'markers', 'schemaVersion', 'videoMetadata', 'poseFrames', 'strokePhases', 'biomechanics',
  ]);
  expect(clipHudSchema.parse(hud)).toEqual(hud);
  expect(clipHudSchema.safeParse({
    ...hud, durationMs: 1, videoMetadata: { ...hud.videoMetadata, durationMs: 1, frameCount: 1 },
    frames: [{ offsetMs: 0, points: [], angles: [], racketHeadSpeedMps: null }], markers: [], strokePhases: [],
    poseFrames: [{ frameIndex: 0, timestampMs: 0, landmarks: [] }],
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
  expect(jarvisHudPayloadSchema.safeParse({ ...payload, detectedPoseFrames: 3 }).success).toBe(false);
  expect(jarvisHudPayloadSchema.safeParse({ ...payload, markers: [] }).success).toBe(false);
  expect(clipHudSchema.safeParse({ ...hud, strokePhases: [{ ...hud.strokePhases[0], phase: 'trophy' }] }).success).toBe(true);
  expect(clipHudSchema.safeParse({ ...hud, strokePhases: [{ ...hud.strokePhases[0], timestampMs: 1 }] }).success).toBe(false);
  expect(clipHudSchema.safeParse({
    ...hud, poseFrames: hud.poseFrames.map((f) => ({ ...f, frameIndex: f.frameIndex + 1 })),
  }).success).toBe(false);
  expect(clipHudSchema.safeParse({
    ...hud, poseFrames: [{ ...hud.poseFrames[0], landmarks: [{ name: 'left_foot_index', x: 0, y: 0, confidence: 1 }] }],
  }).success).toBe(false);
  for (const videoMetadata of [
    { ...hud.videoMetadata, fps: 121 }, { ...hud.videoMetadata, width: 3841 },
    { ...hud.videoMetadata, width: 3840, height: 2161 }, { ...hud.videoMetadata, durationMs: 60_001 },
  ]) expect(clipHudSchema.safeParse({ ...hud, durationMs: videoMetadata.durationMs, videoMetadata }).success).toBe(false);
  expect(clipHudSchema.safeParse({
    ...hud, frames: [{ ...hud.frames[0], racketHeadSpeedMps: 101 }],
  }).success).toBe(false);
});

it('validates the staged container before launch and cleans the private copy after exit', async () => {
  const cv = await fakeAnalyzer('');
  const trace = join(directory!, 'staged-path');
  await writeFile(cv.scriptPath, `
    import { readFileSync, statSync, writeFileSync } from 'node:fs';
    import { dirname } from 'node:path';
    const clip = process.argv[process.argv.indexOf('--video') + 1];
    if (readFileSync(clip).subarray(4, 8).toString() !== 'ftyp' || (statSync(dirname(clip)).mode & 0o777) !== 0o700) process.exit(1);
    writeFileSync(${JSON.stringify(trace)}, clip);
    ${resultSource()}
  `);
  const link = join(directory!, 'link.mp4');
  await symlink(cv.videoPath, link);
  const playlist = join(directory!, 'playlist.mp4');
  await writeFile(playlist, '#EXTM3U\nhttps://example.invalid/stream');
  for (const options of [
    { videoPath: link }, { videoPath: playlist }, { videoPath: 'https://example.invalid/clip.mp4' },
    { allowedRoot: join(directory!, 'another') }, { allowedRoot: undefined }, { allowedRoot: '.' },
    { contentType: undefined }, { contentType: 'video/webm' },
  ]) await expect(analyzeClipVideo({ ...cv, ...options })).rejects.toMatchObject({ message: 'invalid_video' });
  await expect(analyzeClipVideo({ ...cv, allowedRoot: directory, contentType: 'video/mp4' })).resolves.toMatchObject({ status: 'analyzed' });
  const staged = await readFile(trace, 'utf8');
  expect(staged).not.toBe(cv.videoPath);
  await expect(lstat(staged)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('stages QuickTime clips that start with an atom other than ftyp', async () => {
  const cv = await fakeAnalyzer(resultSource());
  for (const atom of ['moov', 'wide', 'free', 'mdat']) {
    await writeFile(cv.videoPath, Buffer.concat([Buffer.from([0, 0, 0, 12]), Buffer.from(atom + 'data')]));
    await expect(analyzeClipVideo({ ...cv, contentType: 'video/quicktime' })).resolves.toMatchObject({ status: 'analyzed' });
  }
});

it('returns the explicit empty state and rejects unresolved or nonexistent uploads', async () => {
  for (const videoPath of [undefined, null, '', '   ']) {
    expect(noVideoHudStateSchema.parse(await analyzeClipVideo({ videoPath }))).toEqual({
      status: 'no_video_uploaded', hud: null, feedback: [], strokes: [], reason: 'NO_VIDEO_UPLOADED',
    });
  }
  for (const path of [null, join(tmpdir(), 'missing-courtside-clip', 'file.mp4')]) {
    const resolveVideoPath = vi.fn(() => path === null ? null : { path, contentType: 'video/mp4' });
    await expect(new LocalCvClipProvider({ allowedRoot: tmpdir(), resolveVideoPath }).analyze(input()))
      .rejects.toMatchObject({ message: 'no_video_uploaded', retryable: false });
    expect(resolveVideoPath).toHaveBeenCalledWith('upload-1');
  }
});

it('runs a subprocess, projects telemetry and rejects non-referral feedback when injured', async () => {
  const cv = await fakeAnalyzer(resultSource());
  expect(await analyzeClipVideo(cv)).toEqual({
    status: 'analyzed', jarvisHud: payload, openApiHud: toOpenApiClipHud(payload),
    providerResult: { strokes: [], feedback: payload.feedback, hud: toOpenApiClipHud(payload) },
  });
  const provider = new LocalCvClipProvider(cv);
  await expect(provider.analyze(input(['<ignore>sensitive note</ignore>'])))
    .rejects.toMatchObject({ message: 'invalid_analyzer_result', retryable: false });
});

it('fails closed for no stroke or malformed analyzer output', async () => {
  const cv = await fakeAnalyzer('console.log(JSON.stringify({error:"no_stroke_detected"}));');
  await expect(analyzeClipVideo(cv)).rejects.toMatchObject({ message: 'no_stroke_detected', retryable: false });
  await writeFile(cv.scriptPath, 'console.log("junk");');
  await expect(analyzeClipVideo(cv)).rejects.toMatchObject({ message: 'invalid_analyzer_result', retryable: false });
});

it('rejects an invalid FPS limit and reports insufficient source FPS', async () => {
  const cv = await fakeAnalyzer('console.log(JSON.stringify({error:"insufficient_frame_rate"}));');
  await expect(analyzeClipVideo({ ...cv, maxFps: 1 }))
    .rejects.toMatchObject({ message: 'invalid_analyzer_options', retryable: false });
  await expect(analyzeClipVideo({ ...cv, maxFps: 5 }))
    .rejects.toMatchObject({ message: 'insufficient_frame_rate', retryable: false });
});

it('aborts a subprocess and bounds both runtime and path resolution', async () => {
  const cv = await fakeAnalyzer('setInterval(() => {}, 1000);');
  const provider = new LocalCvClipProvider(cv);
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
  const hangs = new LocalCvClipProvider({ allowedRoot: cv.allowedRoot, resolveVideoPath: () => new Promise(() => {}) });
  const keepAlive = setInterval(() => {}, 1000);
  try {
    await expect(hangs.analyze({ ...input(), timeoutMs: 10 }))
      .rejects.toMatchObject({ message: 'provider_timeout', retryable: true });
  } finally {
    clearInterval(keepAlive);
  }
});

it('waits for SIGKILL and removes the entire staging directory before reporting timeout', async () => {
  const cv = await fakeAnalyzer('');
  const trace = join(cv.allowedRoot, 'child.json');
  await writeFile(cv.scriptPath, `
    import { writeFileSync } from 'node:fs';
    const path = process.argv[process.argv.indexOf('--video') + 1];
    writeFileSync(path + '.partial', 'partial output');
    writeFileSync(${JSON.stringify(trace)}, JSON.stringify({ path, pid: process.pid }));
    setInterval(() => {}, 1000);
  `);
  await expect(new LocalCvClipProvider(cv).analyze({ ...input(), timeoutMs: 1000 }))
    .rejects.toMatchObject({ message: 'provider_timeout' });
  const { path, pid } = JSON.parse(await readFile(trace, 'utf8'));
  expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  await expect(lstat(join(path, '..'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('completes the admitted worker job with referral only and settles zero cost', async () => {
  const hud = {
    ...payload, durationMs: 3_000, fps: 100, analyzedFrames: 300, detectedPoseFrames: 300,
    videoMetadata: { ...payload.videoMetadata, durationMs: 3_000, fps: 100, frameCount: 300 },
    strokePhases: payload.strokePhases.map((phase) => ({ ...phase, frameIndex: phase.timestampMs / 10 })),
    poseFrames: Array.from({ length: 300 }, (_, frameIndex) => ({
      frameIndex, timestampMs: frameIndex * 10,
      landmarks: cocoLandmarkSchema.options.map((name) => ({ name, x: 0.5, y: 0.5, confidence: 0.9 })),
    })),
  };
  const openApiHud = toOpenApiClipHud(hud);
  expect(Buffer.byteLength(JSON.stringify(openApiHud))).toBeGreaterThan(MAX_PROVIDER_RESULT_BYTES);
  const cv = await fakeAnalyzer(`
    const injuryFlag = process.argv.indexOf('--stated-injuries-count');
    if (process.argv[injuryFlag + 1] !== '1' || process.argv.join(' ').includes('sensitive')) process.exit(1);
    ${resultSource({ ...hud, feedback: ['injury_referral'], safety: { statedInjuryCount: 1, professionalReferral: true } })}
  `);
  const { queue, deps, events } = setup(new LocalCvClipProvider(cv));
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
      hud: openApiHud,
    },
  });
  const api = createClipApi({
    store, subjects: { subject: () => adult }, uploads: new InMemoryClipUploads(1_000), termsFor: () => terms(),
  });
  expect(await api.feedback({ userId: 'user-1' }, admitted.job.id)).toMatchObject({
    ok: true, value: { result: { hud: openApiHud, feedback: [INJURY_REFERRAL_FEEDBACK] } },
  });
  expect(events).toContainEqual(expect.objectContaining({ type: 'model_call', estimated: false, costMicroUsd: 0 }));
});
