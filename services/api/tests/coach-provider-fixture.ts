import { MockClipProvider, providerResultSchema, type ClipProvider } from "@courtside/ai-coach";

export function coachProviderFixture(): ClipProvider {
  const provider = new MockClipProvider({
    usage: { inputTokens: 0, outputTokens: 0, modelCostMicroUsd: 0, videoCostMicroUsd: 0 },
  });
  return { mode: provider.mode, async analyze(input) {
    const response = await provider.analyze(input);
    if (input.clip.durationMs > 1100) return response;
    const result = providerResultSchema.parse(JSON.parse(response.result));
    const last = input.clip.durationMs - 1;
    const offsets = [0, Math.floor(last / 2), last];
    for (const stroke of result.strokes) {
      stroke.phases.forEach((phase, i) => { phase.atMs = offsets[i]; });
      stroke.swingPath.forEach((point, i) => { point.atMs = offsets[i]; });
    }
    return { ...response, result: JSON.stringify(result) };
  } };
}
