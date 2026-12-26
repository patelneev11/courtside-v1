import { z } from 'zod';
import { MAX_ATTEMPTS } from './limits.js';
import { delimitUntrusted } from './boundary.js';
import { subjectRecordSchema, uploadRecordSchema } from './records.js';
import { clipAnalysisRequestSchema, type Clip, type ClipAnalysisRequest } from './schema.js';

const count = z.number().int().nonnegative();
export const admissionTermsSchema = z.object({
  limits: z.object({
    maxClipBytes: count,
    maxClipDurationMs: count,
    maxInputTokens: count,
    maxOutputTokens: count,
    worstCaseCallMicroUsd: count.max(Math.floor(Number.MAX_SAFE_INTEGER / MAX_ATTEMPTS)),
    globalDailyCapMicroUsd: count,
    globalMonthlyCapMicroUsd: count,
  }),
  /** Per-user tier caps, supplied by the API. Periods are UTC calendar months. */
  userAllowance: z.object({ monthlyAnalyses: count, monthlySpendCapMicroUsd: count }),
});
export type AdmissionTerms = z.infer<typeof admissionTermsSchema>;

export interface Usage {
  userAnalysesThisMonth: number;
  userSpendThisMonthMicroUsd: number;
  globalSpendTodayMicroUsd: number;
  globalSpendThisMonthMicroUsd: number;
}

export type RejectionReason =
  | 'invalid_request'
  | 'invalid_terms'
  | 'ledger_overflow'
  | 'age_unverified'
  | 'parental_consent_required'
  | 'consent_required'
  | 'upload_not_found'
  | 'invalid_upload'
  | 'upload_incomplete'
  | 'clip_too_large'
  | 'clip_too_long'
  | 'input_too_long'
  | 'idempotency_conflict'
  | 'quota_exhausted'
  | 'user_spend_cap'
  | 'global_daily_cap'
  | 'global_monthly_cap';

export function reservationMicroUsd(terms: AdmissionTerms): number {
  const cost = admissionTermsSchema.shape.limits.shape.worstCaseCallMicroUsd.parse(terms.limits.worstCaseCallMicroUsd);
  return cost * MAX_ATTEMPTS;
}

export function validateRequest(
  input: unknown,
  { limits }: AdmissionTerms,
): { ok: true; request: ClipAnalysisRequest } | { ok: false; reason: RejectionReason } {
  const parsed = clipAnalysisRequestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: 'invalid_request' };
  // A token is at least one UTF-8 byte, so the byte length bounds the tokens the user's text can add.
  const { statedInjuries } = parsed.data;
  const textBytes = statedInjuries.length === 0 ? 0 : Buffer.byteLength(delimitUntrusted(statedInjuries));
  if (textBytes > limits.maxInputTokens) return { ok: false, reason: 'input_too_long' };
  return { ok: true, request: parsed.data };
}

/** Health data and video may be processed only with recorded consent. */
export function checkConsent(
  record: unknown,
): { ok: true; consentVersion: string } | { ok: false; reason: RejectionReason } {
  const parsed = subjectRecordSchema.safeParse(record);
  if (!parsed.success) {
    const ageKnown = subjectRecordSchema.shape.ageYears.safeParse((record as { ageYears?: unknown })?.ageYears).success;
    return { ok: false, reason: ageKnown ? 'consent_required' : 'age_unverified' };
  }
  const { ageYears, consent, verifiedParentalConsent } = parsed.data;
  if (ageYears < 13 && !verifiedParentalConsent) return { ok: false, reason: 'parental_consent_required' };
  if (!consent.healthData || !consent.video) return { ok: false, reason: 'consent_required' };
  return { ok: true, consentVersion: consent.version };
}

/** A missing upload and another user's upload are indistinguishable to the caller. */
export function checkUpload(
  record: unknown,
  userId: string,
  uploadId: string,
  { limits }: AdmissionTerms,
  now: number,
): { ok: true; clip: Clip } | { ok: false; reason: RejectionReason } {
  const owner = record as { ownerUserId?: unknown; uploadId?: unknown } | undefined;
  if (owner?.ownerUserId !== userId || owner.uploadId !== uploadId) return { ok: false, reason: 'upload_not_found' };
  if ((record as { pending?: unknown }).pending === true) return { ok: false, reason: 'upload_incomplete' };
  const parsed = uploadRecordSchema.safeParse(record);
  if (!parsed.success) return { ok: false, reason: 'invalid_upload' };
  const { ownerUserId: _, ...clip } = parsed.data;
  if (clip.uploadCompletedAt > now) return { ok: false, reason: 'upload_incomplete' };
  if (clip.sizeBytes > limits.maxClipBytes) return { ok: false, reason: 'clip_too_large' };
  if (clip.durationMs > limits.maxClipDurationMs) return { ok: false, reason: 'clip_too_long' };
  return { ok: true, clip };
}

/** Must be evaluated in the same transaction that records the reservation, job and outbox entry. */
export function checkCapacity(usage: Usage, terms: AdmissionTerms): RejectionReason | null {
  const parsed = admissionTermsSchema.safeParse(terms);
  if (!parsed.success) return 'invalid_terms';
  const { limits, userAllowance } = parsed.data;
  const reserve = reservationMicroUsd(parsed.data);
  if (usage.userAnalysesThisMonth >= userAllowance.monthlyAnalyses) return 'quota_exhausted';
  if (reserve > userAllowance.monthlySpendCapMicroUsd - usage.userSpendThisMonthMicroUsd) return 'user_spend_cap';
  if (reserve > limits.globalDailyCapMicroUsd - usage.globalSpendTodayMicroUsd) return 'global_daily_cap';
  if (reserve > limits.globalMonthlyCapMicroUsd - usage.globalSpendThisMonthMicroUsd) return 'global_monthly_cap';
  return null;
}
