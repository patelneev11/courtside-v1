import type { ClipAnalysisResult } from './schema.js';

export const INJURY_REFERRAL_FEEDBACK =
  'You mentioned an injury. Please see a medical professional before working on this stroke.';

/** A backstop, not a complete classifier of medical advice. */
const MEDICAL_ADVICE =
  /\b(ibuprofen|advil|motrin|naproxen|aleve|acetaminophen|paracetamol|tylenol|aspirin|nsaids?|pain ?killers?|cortisone)\b|\b\d+\s?mg\b|\b(through|ignore|push past) (the |your )?pain\b/i;

export function givesMedicalAdvice(feedback: string[]): boolean {
  return feedback.some((line) => MEDICAL_ADVICE.test(line));
}

/**
 * The result that may be served, or null if it must not be. With a stated injury, model text is never
 * served: free text cannot be reliably checked, so it is replaced with a fixed referral.
 */
export function guardInjurySafety(statedInjuries: string[], result: ClipAnalysisResult): ClipAnalysisResult | null {
  if (statedInjuries.length === 0) return givesMedicalAdvice(result.feedback) ? null : result;
  return {
    ...result,
    feedback: [INJURY_REFERRAL_FEEDBACK],
    safety: { acknowledgedInjuries: [...statedInjuries], professionalReferral: true },
  };
}
