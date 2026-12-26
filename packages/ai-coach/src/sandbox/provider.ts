import { readUntrusted } from '../boundary.js';
import type { CallUsage, ClipProvider, ProviderInput } from '../ports.js';
import { INJURY_REFERRAL_FEEDBACK } from '../safety.js';
import type { ClipAnalysisResult, Stroke } from '../schema.js';

const SAMPLE_STROKE: Stroke = {
  type: 'forehand',
  phases: [
    { name: 'unit_turn', atMs: 200 },
    { name: 'contact', atMs: 700 },
    { name: 'follow_through', atMs: 1100 },
  ],
  angles: { shoulderRotationDeg: 90, hipTurnDeg: 45, kneeBendDeg: 30 },
  contactPointHeightCm: 95,
  racketHeadSpeedKph: 100,
  swingPath: [
    { atMs: 200, x: 0.2, y: 0.4 },
    { atMs: 700, x: 0.5, y: 0.5 },
    { atMs: 1100, x: 0.7, y: 0.8 },
  ],
};

/** Deterministic canned output: no network, no keys, and no real video analysis. */
export class MockClipProvider implements ClipProvider {
  readonly mode = 'mock';

  constructor(
    private readonly options: { usage: CallUsage; strokesByUploadId?: Record<string, Stroke[]> },
  ) {}

  async analyze({ clip, untrustedData }: ProviderInput) {
    const { statedInjuries } = readUntrusted(untrustedData);
    const injured = statedInjuries.length > 0;
    const result: ClipAnalysisResult = {
      strokes: structuredClone(this.options.strokesByUploadId?.[clip.uploadId] ?? [SAMPLE_STROKE]),
      feedback: injured
        ? [INJURY_REFERRAL_FEEDBACK]
        : ['Sample sandbox feedback.'],
      safety: { acknowledgedInjuries: [...statedInjuries], professionalReferral: injured },
    };
    return { result, usage: { ...this.options.usage } };
  }
}
