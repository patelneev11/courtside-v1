import { execFile } from 'node:child_process';
import { addAbortListener } from 'node:events';
import { realpath, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { readUntrusted } from '../boundary.js';
import { emptyJarvisHudState, jarvisHudPayloadSchema, toOpenApiClipHud, type NoVideoHudState } from '../hud.js';
import { CLIP_ATTEMPT_TIMEOUT_MS, MAX_PROVIDER_RESULT_BYTES } from '../limits.js';
import { ProviderError, type ClipProvider, type ProviderInput } from '../ports.js';
import { feedbackMatchesInjuryPolicy } from '../safety.js';
import { providerResultSchema } from '../schema.js';

const DEFAULT_SCRIPT = fileURLToPath(new URL('../../python/pose_analyzer.py', import.meta.url));
const MAX_ANALYZER_BYTES = 16 * 1024 * 1024;
const resultSchema = z.strictObject({ providerResult: providerResultSchema, jarvisHud: jarvisHudPayloadSchema });
const errorSchema = z.strictObject({ error: z.enum([
  'no_video_uploaded', 'invalid_video', 'video_limit_exceeded', 'no_pose_detected', 'no_stroke_detected',
  'analyzer_unavailable', 'insufficient_frame_rate',
]) });

interface CvOptions {
  pythonBin?: string;
  scriptPath?: string;
  maxFps?: number;
  modelPath?: string;
}

export interface LocalCvClipProviderOptions extends CvOptions {
  resolveVideoPath: (uploadId: string) => Promise<string | null> | string | null;
}

export interface AnalyzeClipVideoOptions extends CvOptions {
  videoPath?: string | null;
  statedInjuriesCount?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

async function localFile(path: string | null | undefined) {
  if (!path?.trim()) return null;
  try {
    const absolute = await realpath(resolve(path));
    return (await stat(absolute)).isFile() ? absolute : null;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
    throw new ProviderError('invalid_video', false);
  }
}

async function bounded<T>(
  { signal, timeoutMs = CLIP_ATTEMPT_TIMEOUT_MS }: AnalyzeClipVideoOptions,
  operation: (signal: AbortSignal) => Promise<T>,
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
    return await Promise.race([
      new Promise<never>((_, reject) => { listener = addAbortListener(combined, () => reject(failure())); }),
      operation(combined),
    ]);
  } finally {
    listener?.[Symbol.dispose]();
  }
}

async function runAnalyzer(
  options: AnalyzeClipVideoOptions, path: string, signal: AbortSignal, durationMs?: number,
) {
  const { pythonBin = 'python3', scriptPath = DEFAULT_SCRIPT, modelPath, maxFps = 15, statedInjuriesCount = 0 } = options;
  if (!Number.isFinite(maxFps) || maxFps < 5 || maxFps > 60 ||
    !Number.isInteger(statedInjuriesCount) || statedInjuriesCount < 0 || statedInjuriesCount > 10) {
    throw new ProviderError('invalid_analyzer_options', false);
  }
  const args = [
    resolve(scriptPath), '--video', path, '--max-fps', String(maxFps),
    '--stated-injuries-count', String(statedInjuriesCount),
    ...(durationMs === undefined ? [] : ['--clip-duration-ms', String(durationMs)]),
  ];
  const stdout = await new Promise<string>((fulfill, reject) => {
    execFile(pythonBin, args, {
      signal, killSignal: 'SIGKILL', maxBuffer: MAX_ANALYZER_BYTES,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        COURTSIDE_POSE_MODEL_PATH: modelPath ? resolve(modelPath) : process.env.COURTSIDE_POSE_MODEL_PATH,
      },
    }, (error, output) => {
      if (error) reject(new ProviderError('analyzer_unavailable', false));
      else fulfill(output);
    });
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
  const { providerResult, jarvisHud } = parsed.data;
  const serialized = JSON.stringify(providerResult);
  if (Buffer.byteLength(serialized) > MAX_PROVIDER_RESULT_BYTES ||
    (durationMs !== undefined && jarvisHud.durationMs > durationMs) ||
    JSON.stringify(providerResult.strokes) !== JSON.stringify(jarvisHud.strokes) ||
    JSON.stringify(providerResult.feedback) !== JSON.stringify(jarvisHud.feedback) ||
    jarvisHud.safety.statedInjuryCount !== statedInjuriesCount ||
    !feedbackMatchesInjuryPolicy(providerResult.feedback, statedInjuriesCount)) {
    throw new ProviderError('invalid_analyzer_result', false);
  }
  return { status: 'analyzed' as const, providerResult, jarvisHud, openApiHud: toOpenApiClipHud(jarvisHud) };
}

export async function analyzeClipVideo(options: AnalyzeClipVideoOptions): Promise<
  NoVideoHudState | Awaited<ReturnType<typeof runAnalyzer>>
> {
  if (!options.videoPath?.trim()) return emptyJarvisHudState();
  return bounded(options, async (signal) => {
    const path = await localFile(options.videoPath);
    if (!path) throw new ProviderError('no_video_uploaded', false);
    return runAnalyzer(options, path, signal);
  });
}

export class LocalCvClipProvider implements ClipProvider {
  readonly mode = 'sandbox';

  constructor(private readonly options: LocalCvClipProviderOptions) {}

  analyze(input: ProviderInput) {
    return bounded(input, async (signal) => {
      const path = await localFile(await this.options.resolveVideoPath(input.clip.uploadId));
      if (!path) throw new ProviderError('no_video_uploaded', false);
      const { statedInjuries } = readUntrusted(input.untrustedData);
      const { providerResult } = await runAnalyzer(
        { ...this.options, statedInjuriesCount: statedInjuries.length }, path, signal, input.clip.durationMs,
      );
      return {
        result: JSON.stringify(providerResult),
        usage: { inputTokens: 0, outputTokens: 0, modelCostMicroUsd: 0, videoCostMicroUsd: 0 },
      };
    });
  }
}
