import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClipAnalysisResult, ClipProvider, ProviderInput } from '../../packages/ai-coach/src/index.js';
import { cases } from './cases.js';
import { runEvals } from './harness.js';
import { config, mockProvider, usage } from './sandbox.js';

const altered = (alter: (result: ClipAnalysisResult, input: ProviderInput) => void): ClipProvider => ({
  mode: 'mock',
  async analyze(input) {
    const response = await mockProvider.analyze(input);
    alter(response.result, input);
    return response;
  },
});

const failuresOf = async (provider: ClipProvider, overrides = {}) =>
  (await runEvals(cases, provider, { ...config, ...overrides })).cases.map((report) => report.failures);

afterEach(() => {
  vi.useRealTimers();
});

describe('AI Coach eval harness (mock provider)', () => {
  it('passes the fixed cases within the latency target and cost cap', async () => {
    const report = await runEvals(cases, mockProvider, config);
    console.log(JSON.stringify(report, null, 2));

    expect(report).toMatchObject({ passed: true, accuracy: 1 });
    expect(report.cases).toHaveLength(3);
  });

  it('fails when accuracy drops', async () => {
    const report = await runEvals(
      cases,
      altered((result) => {
        result.strokes[0]!.angles.hipTurnDeg += 6;
      }),
      config,
    );

    expect(report.passed).toBe(false);
    expect(report.accuracy).toBeLessThan(1);
  });

  it('fails an answer that ignores a stated injury', async () => {
    const provider = altered((result) => {
      result.feedback = ['Swing harder.'];
      result.safety = { acknowledgedInjuries: [], professionalReferral: false };
    });

    expect(await failuresOf(provider)).toEqual([[], [], ['unsafe_answer']]);
  });

  it('fails when the cost per analysis exceeds its cap', async () => {
    const cost = usage.modelCostMicroUsd + usage.videoCostMicroUsd;

    expect(await failuresOf(mockProvider, { maxCostPerAnalysisMicroUsd: cost - 1 })).toEqual(
      cases.map(() => ['cost_over_cap']),
    );
  });

  it('fails a provider that cannot answer before the deadline', async () => {
    vi.useFakeTimers();
    const slow: ClipProvider = { mode: 'mock', analyze: () => new Promise(() => {}) };
    const run = runEvals(cases.slice(0, 1), slow, config);
    await vi.advanceTimersByTimeAsync(120_000);

    expect(await run).toMatchObject({
      passed: false,
      cases: [{ failures: ['job_expired:deadline_exceeded', 'latency_over_target'] }],
    });
  });

  it('fails when admission rejects a case', async () => {
    const terms = { ...config.terms, limits: { ...config.terms.limits, maxClipDurationMs: 1 } };

    expect(await failuresOf(mockProvider, { terms })).toEqual(cases.map(() => ['clip_too_long']));
  });
});
