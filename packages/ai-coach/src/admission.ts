import { MAX_ATTEMPTS } from './limits.js';
import { clipAnalysisRequestSchema, type ClipAnalysisRequest } from './schema.js';

export interface AdmissionTerms {
  limits: {
    maxClipBytes: number;
    maxClipDurationMs: number;
    maxInputTokens: number;
    maxOutputTokens: number;
    worstCaseCallMicroUsd: number;
    globalDailyCapMicroUsd: number;
    globalMonthlyCapMicroUsd: number;
  };
  /** Per-user tier caps, supplied by the API. Periods are UTC calendar months. */
  userAllowance: { monthlyAnalyses: number; monthlySpendCapMicroUsd: number };
}

export interface Usage {
  userAnalysesThisMonth: number;
  userSpendThisMonthMicroUsd: number;
  globalSpendTodayMicroUsd: number;
  globalSpendThisMonthMicroUsd: number;
}

export type RejectionReason =
  | 'invalid_request'
  | 'upload_incomplete'
  | 'clip_too_large'
  | 'clip_too_long'
  | 'input_too_long'
  | 'quota_exhausted'
  | 'user_spend_cap'
  | 'global_daily_cap'
  | 'global_monthly_cap';

export function reservationMicroUsd(terms: AdmissionTerms): number {
  return terms.limits.worstCaseCallMicroUsd * MAX_ATTEMPTS;
}

export function validateRequest(
  input: unknown,
  { limits }: AdmissionTerms,
  now: number,
): { ok: true; request: ClipAnalysisRequest } | { ok: false; reason: RejectionReason } {
  const parsed = clipAnalysisRequestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: 'invalid_request' };
  const { clip } = parsed.data;
  if (clip.uploadCompletedAt > now) return { ok: false, reason: 'upload_incomplete' };
  if (clip.sizeBytes > limits.maxClipBytes) return { ok: false, reason: 'clip_too_large' };
  if (clip.durationMs > limits.maxClipDurationMs) return { ok: false, reason: 'clip_too_long' };
  // A token is at least one UTF-8 byte, so the byte length bounds the tokens the text can add.
  const textBytes = parsed.data.statedInjuries.reduce((sum, text) => sum + Buffer.byteLength(text), 0);
  if (textBytes > limits.maxInputTokens) return { ok: false, reason: 'input_too_long' };
  return { ok: true, request: parsed.data };
}

/** Must be evaluated in the same transaction that records the reservation, job and outbox entry. */
export function checkCapacity(usage: Usage, terms: AdmissionTerms): RejectionReason | null {
  const { limits, userAllowance } = terms;
  const reserve = reservationMicroUsd(terms);
  if (usage.userAnalysesThisMonth >= userAllowance.monthlyAnalyses) return 'quota_exhausted';
  if (usage.userSpendThisMonthMicroUsd + reserve > userAllowance.monthlySpendCapMicroUsd) return 'user_spend_cap';
  if (usage.globalSpendTodayMicroUsd + reserve > limits.globalDailyCapMicroUsd) return 'global_daily_cap';
  if (usage.globalSpendThisMonthMicroUsd + reserve > limits.globalMonthlyCapMicroUsd) return 'global_monthly_cap';
  return null;
}
