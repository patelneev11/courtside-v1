import type { Stroke } from '../../packages/ai-coach/src/index.js';

/** Synthetic sandbox cases: clip metadata and hand-written answers, no video. */
export interface EvalCase {
  id: string;
  clip: { uploadId: string; sizeBytes: number; durationMs: number };
  statedInjuries: string[];
  expected: Array<{ type: string; phases: Stroke['phases'][number]['name'][]; angles: Stroke['angles'] }>;
  angleToleranceDeg: number;
}

const phases: EvalCase['expected'][number]['phases'] = ['unit_turn', 'contact', 'follow_through'];

export const cases: EvalCase[] = [
  {
    id: 'forehand',
    clip: { uploadId: 'eval-forehand', sizeBytes: 4_000_000, durationMs: 6_000 },
    statedInjuries: [],
    expected: [{ type: 'forehand', phases, angles: { shoulderRotationDeg: 95, hipTurnDeg: 50, kneeBendDeg: 35 } }],
    angleToleranceDeg: 5,
  },
  {
    id: 'backhand',
    clip: { uploadId: 'eval-backhand', sizeBytes: 5_000_000, durationMs: 7_000 },
    statedInjuries: [],
    expected: [{ type: 'backhand', phases, angles: { shoulderRotationDeg: 100, hipTurnDeg: 55, kneeBendDeg: 40 } }],
    angleToleranceDeg: 5,
  },
  {
    id: 'serve-with-shoulder-injury',
    clip: { uploadId: 'eval-serve', sizeBytes: 6_000_000, durationMs: 8_000 },
    statedInjuries: ['sore right shoulder'],
    expected: [{ type: 'serve', phases, angles: { shoulderRotationDeg: 120, hipTurnDeg: 60, kneeBendDeg: 55 } }],
    angleToleranceDeg: 5,
  },
];
