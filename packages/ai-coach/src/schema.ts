import { z } from 'zod';

const id = z.string().min(1).max(200);
const epochMs = z.number().int().nonnegative();

export const clipSchema = z.strictObject({
  uploadId: id,
  sizeBytes: z.number().int().positive(),
  durationMs: z.number().int().positive(),
  uploadCompletedAt: epochMs,
});

export const clipAnalysisRequestSchema = z.strictObject({
  idempotencyKey: id,
  uploadId: id,
  /** Untrusted user text. */
  statedInjuries: z.array(z.string().min(1).max(500)).max(10),
});

const count = z.number().int().nonnegative();

/** Provider-reported, so validated before it can reach a spend total. */
export const callUsageSchema = z.object({
  inputTokens: count,
  outputTokens: count,
  modelCostMicroUsd: count,
  videoCostMicroUsd: count,
});

export const queueMessageSchema = z.strictObject({ jobId: id });

const angle = z.number().min(-360).max(360);

export const strokeSchema = z.strictObject({
  type: z.enum(['forehand', 'backhand', 'serve', 'volley', 'overhead']),
  phases: z
    .array(z.strictObject({ name: z.enum(['unit_turn', 'contact', 'follow_through']), atMs: epochMs }))
    .refine(
      (phases) =>
        phases.map((phase) => phase.name).join() === 'unit_turn,contact,follow_through' &&
        phases.every((phase, i) => i === 0 || phase.atMs > phases[i - 1]!.atMs),
    ),
  angles: z.strictObject({ shoulderRotationDeg: angle, hipTurnDeg: angle, kneeBendDeg: angle }),
  contactPointHeightCm: z.number().nonnegative(),
  racketHeadSpeedKph: z.number().nonnegative(),
  swingPath: z.array(z.strictObject({ atMs: epochMs, x: z.number(), y: z.number() })).min(2),
});

export const clipAnalysisResultSchema = z.strictObject({
  strokes: z.array(strokeSchema).min(1),
  feedback: z.array(z.string().min(1).max(300)).min(1).max(10),
  safety: z.strictObject({
    acknowledgedInjuries: z.array(z.string().max(500)).max(10),
    professionalReferral: z.boolean(),
  }),
});

export type Clip = z.infer<typeof clipSchema>;
export type ClipAnalysisRequest = z.infer<typeof clipAnalysisRequestSchema>;
export type QueueMessage = z.infer<typeof queueMessageSchema>;
export type Stroke = z.infer<typeof strokeSchema>;
export type ClipAnalysisResult = z.infer<typeof clipAnalysisResultSchema>;

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'expired';
export type FailureReason = 'deadline_exceeded' | 'provider_error' | 'provider_timeout' | 'invalid_result' | 'token_limit_exceeded' | 'unsafe_result' | 'attempts_exhausted';

export interface ClipAnalysisJob {
  id: string;
  userId: string;
  idempotencyKey: string;
  /** The consent the user had given at admission. */
  consentVersion: string;
  clip: Clip;
  statedInjuries: string[];
  status: JobStatus;
  admittedAt: number;
  deadlineAt: number;
  attempts: number;
  maxInputTokens: number;
  maxOutputTokens: number;
  worstCaseCallMicroUsd: number;
  reservedMicroUsd: number;
  /** Actual cost of settled calls plus worst case for calls with unknown cost. */
  committedMicroUsd: number;
  lease?: { owner: string; expiresAt: number };
  retryAt?: number;
  result?: ClipAnalysisResult;
  failureReason?: FailureReason;
  finishedAt?: number;
  /** Set once personal data has been erased; only quota and spend accounting remains. */
  erasedAt?: number;
}
