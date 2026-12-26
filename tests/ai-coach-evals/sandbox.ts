import { MockClipProvider, type Stroke } from '../../packages/ai-coach/src/index.js';
import { cases } from './cases.js';
import type { EvalConfig } from './harness.js';

/** Placeholder sandbox values, not approved product limits or real provider prices. */
export const config: EvalConfig = {
  baselineAccuracy: 1,
  maxCostPerAnalysisMicroUsd: 200_000,
  terms: {
    limits: {
      maxClipBytes: 50_000_000,
      maxClipDurationMs: 30_000,
      maxInputTokens: 4_000,
      maxOutputTokens: 1_000,
      worstCaseCallMicroUsd: 100_000,
      globalDailyCapMicroUsd: 10_000_000,
      globalMonthlyCapMicroUsd: 100_000_000,
    },
    userAllowance: { monthlyAnalyses: 100, monthlySpendCapMicroUsd: 10_000_000 },
  },
};

export const usage = { inputTokens: 1_200, outputTokens: 400, modelCostMicroUsd: 12_000, videoCostMicroUsd: 3_000 };

const strokesByUploadId: Record<string, Stroke[]> = Object.fromEntries(
  cases.map(({ clip, expected }) => [
    clip.uploadId,
    expected.map(({ type, phases, angles }) => ({
      type,
      phases: phases.map((name, index) => ({ name, atMs: index * 500 })),
      angles,
      contactPointHeightCm: 100,
      racketHeadSpeedKph: 110,
      swingPath: [],
    })),
  ]),
);

export const mockProvider = new MockClipProvider({ usage, strokesByUploadId });
