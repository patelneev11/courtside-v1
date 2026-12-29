import { z } from 'zod';
import { cvClipHudSchema } from './cv-hud-contract.js';
import { MAX_HUD_STROKES, MAX_SWING_POINTS_PER_STROKE } from './limits.js';

const id = z.string().min(1).max(200);
const epochMs = z.number().int().nonnegative();

export const idempotencyKeySchema = z.string().min(1).max(255);
export const createClipJobInputSchema = z.strictObject({ uploadId: z.uuid() });

export const clipSchema = z.strictObject({
  uploadId: id,
  sizeBytes: z.number().int().positive(),
  durationMs: z.number().int().positive(),
  uploadCompletedAt: epochMs,
});

export const clipAnalysisRequestSchema = z.strictObject({
  idempotencyKey: idempotencyKeySchema,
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
}).refine(({ modelCostMicroUsd, videoCostMicroUsd }) => Number.isSafeInteger(modelCostMicroUsd + videoCostMicroUsd));

export const queueMessageSchema = z.strictObject({ jobId: id });

const angle = z.number().min(-360).max(360);
const coordinate = z.number().min(0).max(1);

export const strokeSchema = z.strictObject({
  type: z.enum(['forehand', 'backhand', 'serve', 'volley', 'overhead']),
  phases: z
    .array(z.strictObject({ name: z.enum(['unit_turn', 'contact', 'follow_through']), atMs: epochMs }))
    .length(3)
    .refine(
      (phases) =>
        phases.map((phase) => phase.name).join() === 'unit_turn,contact,follow_through' &&
        phases.every((phase, i) => i === 0 || phase.atMs > phases[i - 1]!.atMs),
    ),
  angles: z.strictObject({ shoulderRotationDeg: angle, hipTurnDeg: angle, kneeBendDeg: angle }),
  contactPointHeightCm: z.number().nonnegative(),
  racketHeadSpeedKph: z.number().nonnegative(),
  swingPath: z
    .array(z.strictObject({ atMs: epochMs, x: coordinate, y: coordinate }))
    .min(2).max(MAX_SWING_POINTS_PER_STROKE)
    .refine((points) => points.every((point, i) => i === 0 || point.atMs > points[i - 1]!.atMs)),
});

export const FEEDBACK_TEMPLATES = Object.freeze({
  early_turn: 'Start your unit turn before the ball reaches you.',
  contact_in_front: 'Aim to meet the ball in front of your body.',
  finish_swing: 'Let your swing finish smoothly after contact.',
  injury_referral: 'You mentioned an injury. Please see a medical professional before working on this stroke.',
} as const);

export const feedbackCodesSchema = z.array(z.enum([
  'early_turn', 'contact_in_front', 'finish_swing', 'injury_referral',
])).min(1).max(10);

export const providerResultShape = z.strictObject({
  strokes: z.array(strokeSchema).max(MAX_HUD_STROKES),
  feedback: z.array(z.string().min(1).max(300)).min(1).max(10),
  hud: cvClipHudSchema.optional(),
}).refine(({ strokes, hud }) => strokes.length > 0 || hud !== undefined);

export const providerResultSchema = providerResultShape.safeExtend({ feedback: feedbackCodesSchema });

export type ProviderResult = z.infer<typeof providerResultSchema>;

export const clipAnalysisResultSchema = providerResultShape.safeExtend({
  feedback: z.array(z.literal(Object.values(FEEDBACK_TEMPLATES))).min(1).max(10),
  safety: z.strictObject({
    statedInjuryCount: count.max(10),
    professionalReferral: z.boolean(),
  }),
});

export type Clip = z.infer<typeof clipSchema>;
export type ClipAnalysisRequest = z.infer<typeof clipAnalysisRequestSchema>;
export type QueueMessage = z.infer<typeof queueMessageSchema>;
export type Stroke = z.infer<typeof strokeSchema>;
export type ClipAnalysisResult = z.infer<typeof clipAnalysisResultSchema>;

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'expired';
export type FailureReason = 'deadline_exceeded' | 'provider_error' | 'provider_timeout' | 'invalid_result' | 'token_limit_exceeded' | 'unsafe_result' | 'attempts_exhausted' | 'consent_withdrawn' | 'cost_overrun';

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
