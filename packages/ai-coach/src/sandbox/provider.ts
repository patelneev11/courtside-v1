import { readUntrusted } from '../boundary.js';
import { ProviderError, type CallUsage, type ClipProvider, type ProviderInput } from '../ports.js';
import type { ProviderResult, Stroke } from '../schema.js';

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

function sampleStrokes(durationMs: number): Stroke[] {
  const stroke = structuredClone(SAMPLE_STROKE);
  const phaseCount = stroke.phases.length;
  if (durationMs < phaseCount) throw new ProviderError('clip_too_short', false);
  const lastOffset = stroke.phases[phaseCount - 1]!.atMs;
  if (durationMs <= lastOffset) {
    const scaleOffset = ({ atMs }: { atMs: number }, index: number) => {
      // Leave one millisecond per phase so rounding cannot merge adjacent points.
      return Math.floor((atMs / lastOffset) * (durationMs - phaseCount)) + index;
    };
    stroke.phases.forEach((phase, i) => { phase.atMs = scaleOffset(phase, i); });
    stroke.swingPath.forEach((point, i) => { point.atMs = scaleOffset(point, i); });
  }
  return [stroke];
}

/** Deterministic canned output: no network, no keys, and no real video analysis. */
export class MockClipProvider implements ClipProvider {
  readonly mode = 'mock';

  constructor(
    private readonly options: { usage: CallUsage; strokesByUploadId?: Record<string, Stroke[]> },
  ) {}

  async analyze({ clip, untrustedData }: ProviderInput) {
    const { statedInjuries } = readUntrusted(untrustedData);
    const injured = statedInjuries.length > 0;
    const fixture = this.options.strokesByUploadId?.[clip.uploadId];
    const result: ProviderResult = {
      strokes: fixture ? structuredClone(fixture) : sampleStrokes(clip.durationMs),
      feedback: injured ? ['injury_referral'] : ['early_turn'],
    };
    return { result: JSON.stringify(result), usage: { ...this.options.usage } };
  }
}
