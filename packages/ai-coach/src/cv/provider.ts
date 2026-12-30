import { execFile } from 'node:child_process';
import { addAbortListener } from 'node:events';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { readUntrusted } from '../boundary.js';
import { emptyJarvisHudState, jarvisHudPayloadSchema, toOpenApiClipHud, type NoVideoHudState } from '../hud.js';
import { CLIP_ATTEMPT_TIMEOUT_MS, MAX_CV_PROVIDER_RESULT_BYTES } from '../limits.js';
import { ProviderError, type ClipProvider, type ProviderInput } from '../ports.js';
import { feedbackMatchesInjuryPolicy } from '../safety.js';
import { providerResultSchema } from '../schema.js';

const DEFAULT_SCRIPT = fileURLToPath(new URL('../../python/pose_analyzer.py', import.meta.url));
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const resultSchema = z.strictObject({ jarvisHud: jarvisHudPayloadSchema });
const errorSchema = z.strictObject({ error: z.enum([
  'no_video_uploaded', 'invalid_video', 'video_limit_exceeded', 'no_pose_detected', 'no_stroke_detected',
  'analyzer_unavailable', 'insufficient_frame_rate',
]) });

interface CvOptions {
  pythonBin?: string;
  scriptPath?: string;
  maxFps?: number;
  modelPath?: string;
  allowedRoot?: string;
}

export interface LocalCvClipProviderOptions extends CvOptions {
  allowedRoot: string;
  resolveVideoPath: (uploadId: string) => Promise<ResolvedVideo | null> | ResolvedVideo | null;
}

type ResolvedVideo = { path: string; contentType: string };

export interface AnalyzeClipVideoOptions extends CvOptions {
  videoPath?: string | null;
  contentType?: string;
  statedInjuriesCount?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

async function withStagedVideo<T>(
  video: ResolvedVideo | null | undefined, allowedRoot: string | undefined, signal: AbortSignal,
  analyze: (path: string) => Promise<T>,
): Promise<T> {
  if (video == null) throw new ProviderError('no_video_uploaded', false);
  const { path, contentType } = video;
  const invalid = () => new ProviderError('invalid_video', false);
  if (typeof path !== 'string' || !path.trim() || typeof contentType !== 'string' || !contentType ||
    typeof allowedRoot !== 'string' || !isAbsolute(allowedRoot)) throw invalid();
  if (/^(?:[a-z][a-z\d+.-]*:|#EXTM3U)/i.test(path.trim())) throw invalid();
  const absolute = resolve(path);
  const root = resolve(allowedRoot);
  const rel = relative(root, absolute);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw invalid();
  try {
    if (!(await lstat(root)).isDirectory() || await realpath(root) !== root) throw invalid();
  } catch {
    throw invalid();
  }
  let directory: string | undefined;
  try {
    const ancestors: string[] = [];
    for (let entry = absolute; dirname(entry) !== entry; entry = dirname(entry)) ancestors.unshift(entry);
    for (const entry of ancestors) {
      if ((await lstat(entry)).isSymbolicLink()) throw invalid();
    }
    const source = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let staged: string;
    try {
      if (await realpath(`/proc/self/fd/${source.fd}`) !== absolute) throw invalid();
      const before = await source.stat({ bigint: true });
      if (!before.isFile() || before.size < 12n) throw invalid();
      if (before.size > MAX_VIDEO_BYTES) throw new ProviderError('video_limit_exceeded', false);
      const header = Buffer.alloc(12);
      if ((await source.read(header, 0, header.length, 0)).bytesRead !== header.length) throw invalid();
      const atom = header.toString('latin1', 4, 8);
      const extension = ['ftyp', 'moov', 'wide', 'free', 'mdat'].includes(atom) && header.readUInt32BE(0) >= 8 ? 'mp4'
        : header.readUInt32BE(0) === 0x1a45dfa3 ? 'webm'
          : header.toString('ascii', 0, 4) === 'OggS' ? 'ogv'
            : header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'AVI ' ? 'avi' : null;
      if (!extension) throw invalid();
      const containerTypes = {
        mp4: ['video/mp4', 'video/quicktime'],
        webm: ['video/webm', 'video/x-matroska'],
        ogv: ['video/ogg'],
        avi: ['video/x-msvideo', 'video/avi'],
      };
      if (!containerTypes[extension].includes(contentType)) throw invalid();
      signal.throwIfAborted();
      directory = await mkdtemp(join(tmpdir(), 'courtside-cv-job-'));
      staged = join(directory, `clip.${extension}`);
      const output = await open(staged, 'wx', 0o600);
      try {
        const bytes = Buffer.alloc(64 * 1024);
        for (let offset = 0; offset < Number(before.size);) {
          signal.throwIfAborted();
          const { bytesRead } = await source.read(bytes, 0, Math.min(bytes.length, Number(before.size) - offset), offset);
          if (!bytesRead || (offset === 0 && !bytes.subarray(0, header.length).equals(header))) throw invalid();
          await output.writeFile(bytes.subarray(0, bytesRead));
          offset += bytesRead;
        }
        const after = await source.stat({ bigint: true });
        if (after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) throw invalid();
      } finally {
        await output.close();
      }
    } finally {
      await source.close();
    }
    signal.throwIfAborted();
    return await analyze(staged);
  } catch (error) {
    if (error instanceof ProviderError || signal.aborted) throw error;
    if (!directory && ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      throw new ProviderError('no_video_uploaded', false);
    }
    throw invalid();
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}

async function bounded<T>(
  { signal, timeoutMs = CLIP_ATTEMPT_TIMEOUT_MS }: AnalyzeClipVideoOptions,
  operation: (signal: AbortSignal, untilAborted: <R>(promise: Promise<R>) => Promise<R>) => Promise<T>,
): Promise<T> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > CLIP_ATTEMPT_TIMEOUT_MS) {
    throw new ProviderError('provider_timeout', true);
  }
  const timer = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timer]) : timer;
  const failure = () => timer.aborted
    ? new ProviderError('provider_timeout', true)
    : new ProviderError('provider_aborted', false);
  if (combined.aborted) throw failure();
  let listener: ReturnType<typeof addAbortListener> | undefined;
  try {
    const result = await operation(combined, (promise) => Promise.race([
      new Promise<never>((_, reject) => { listener = addAbortListener(combined, () => reject(failure())); }), promise,
    ]));
    combined.throwIfAborted();
    return result;
  } catch (error) {
    if (combined.aborted) throw failure();
    throw error;
  } finally {
    listener?.[Symbol.dispose]();
  }
}

async function runAnalyzer(
  options: AnalyzeClipVideoOptions, path: string, signal: AbortSignal, durationMs?: number,
) {
  const { pythonBin = 'python3', scriptPath = DEFAULT_SCRIPT, modelPath, maxFps, statedInjuriesCount = 0 } = options;
  if ((maxFps !== undefined && (!Number.isFinite(maxFps) || maxFps < 5 || maxFps > 120)) ||
    !Number.isInteger(statedInjuriesCount) || statedInjuriesCount < 0 || statedInjuriesCount > 10) {
    throw new ProviderError('invalid_analyzer_options', false);
  }
  const args = [
    resolve(scriptPath), '--video', path, ...(maxFps === undefined ? [] : ['--max-fps', String(maxFps)]),
    '--stated-injuries-count', String(statedInjuriesCount),
    ...(durationMs === undefined ? [] : ['--clip-duration-ms', String(durationMs)]),
  ];
  const stdout = await new Promise<string>((fulfill, reject) => {
    let aborted = false;
    let completed: { error: Error | null; output: string } | undefined;
    let closed = false;
    const finish = () => {
      if (!closed || !completed) return;
      listener[Symbol.dispose]();
      if (completed.error || aborted) reject(new ProviderError('analyzer_unavailable', false));
      else fulfill(completed.output);
    };
    const child = execFile(pythonBin, args, {
      killSignal: 'SIGKILL', maxBuffer: MAX_CV_PROVIDER_RESULT_BYTES,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        PYTHONDONTWRITEBYTECODE: '1',
        COURTSIDE_CV_SUPERVISED: '1',
        COURTSIDE_POSE_MODEL_PATH: modelPath ? resolve(modelPath) : process.env.COURTSIDE_POSE_MODEL_PATH,
      },
    }, (error, output) => {
      completed = { error, output };
      finish();
    });
    const listener = addAbortListener(signal, () => { aborted = true; child.kill('SIGKILL'); });
    child.once('close', () => { closed = true; finish(); });
  });
  let decoded: unknown;
  try {
    decoded = JSON.parse(stdout);
  } catch {
    throw new ProviderError('invalid_analyzer_result', false);
  }
  const failure = errorSchema.safeParse(decoded);
  if (failure.success) throw new ProviderError(failure.data.error, false);
  const parsed = resultSchema.safeParse(decoded);
  if (!parsed.success) throw new ProviderError('invalid_analyzer_result', false);
  const { jarvisHud } = parsed.data;
  const openApiHud = toOpenApiClipHud(jarvisHud);
  const providerResult = providerResultSchema.parse({ strokes: [], feedback: jarvisHud.feedback, hud: openApiHud });
  if (Buffer.byteLength(JSON.stringify(providerResult)) > MAX_CV_PROVIDER_RESULT_BYTES ||
    (durationMs !== undefined && jarvisHud.durationMs > durationMs) ||
    jarvisHud.safety.statedInjuryCount !== statedInjuriesCount ||
    !feedbackMatchesInjuryPolicy(providerResult.feedback, statedInjuriesCount)) {
    throw new ProviderError('invalid_analyzer_result', false);
  }
  return { status: 'analyzed' as const, providerResult, jarvisHud, openApiHud };
}

export async function analyzeClipVideo(options: AnalyzeClipVideoOptions): Promise<
  NoVideoHudState | Awaited<ReturnType<typeof runAnalyzer>>
> {
  const { videoPath, contentType } = options;
  if (!videoPath?.trim()) return emptyJarvisHudState();
  if (!contentType) throw new ProviderError('invalid_video', false);
  const video = { path: videoPath, contentType };
  return bounded(options, (signal) => withStagedVideo(video, options.allowedRoot, signal,
    (path) => runAnalyzer(options, path, signal)));
}

export class LocalCvClipProvider implements ClipProvider {
  readonly mode = 'sandbox';

  constructor(private readonly options: LocalCvClipProviderOptions) {}

  analyze(input: ProviderInput) {
    return bounded(input, async (signal, untilAborted) => {
      const source = await untilAborted(Promise.resolve(this.options.resolveVideoPath(input.clip.uploadId)));
      const { statedInjuries } = readUntrusted(input.untrustedData);
      const { providerResult } = await withStagedVideo(source, this.options.allowedRoot, signal, (path) => runAnalyzer(
        { ...this.options, statedInjuriesCount: statedInjuries.length }, path, signal, input.clip.durationMs,
      ));
      return {
        result: JSON.stringify(providerResult),
        usage: { inputTokens: 0, outputTokens: 0, modelCostMicroUsd: 0, videoCostMicroUsd: 0 },
      };
    });
  }
}
