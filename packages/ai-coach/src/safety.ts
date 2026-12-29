import { FEEDBACK_TEMPLATES, type ClipAnalysisResult, type ProviderResult } from './schema.js';

export const INJURY_REFERRAL_FEEDBACK = FEEDBACK_TEMPLATES.injury_referral;

export function feedbackMatchesInjuryPolicy(
  feedback: ProviderResult['feedback'],
  statedInjuryCount: number,
): boolean {
  return statedInjuryCount > 0
    ? feedback.length === 1 && feedback[0] === 'injury_referral'
    : feedback.every((code) => code !== 'injury_referral');
}

export function renderCoachingResult(
  { strokes, feedback, hud }: ProviderResult,
  statedInjuryCount: number,
): ClipAnalysisResult | null {
  if (statedInjuryCount === 0 && !feedbackMatchesInjuryPolicy(feedback, statedInjuryCount)) return null;
  return {
    strokes,
    ...(hud && { hud }),
    feedback: statedInjuryCount > 0 ? [INJURY_REFERRAL_FEEDBACK] : feedback.map((code) => FEEDBACK_TEMPLATES[code]),
    safety: { statedInjuryCount, professionalReferral: statedInjuryCount > 0 },
  };
}
