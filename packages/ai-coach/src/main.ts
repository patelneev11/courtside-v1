// Sandbox-only run of one sample job; no SQS, Postgres or model adapters exist yet.
import { publishOutbox } from './publisher.js';
import { MockClipProvider } from './sandbox/provider.js';
import { InMemoryQueue } from './sandbox/queue.js';
import { InMemoryJobStore } from './sandbox/store.js';
import { runWorker } from './worker.js';

const store = new InMemoryJobStore();
const queue = new InMemoryQueue({ maxReceiveCount: 3, visibilityTimeoutSeconds: 1 });
const stop = new AbortController();

await store.admit(
  {
    userId: 'sandbox-user',
    idempotencyKey: 'sandbox-run',
    clip: { uploadId: 'sample', sizeBytes: 1_000, durationMs: 2_000, uploadCompletedAt: Date.now() },
    statedInjuries: [],
  },
  {
    limits: {
      maxClipBytes: 1_000,
      maxClipDurationMs: 2_000,
      maxInputTokens: 1,
      maxOutputTokens: 1,
      worstCaseCallMicroUsd: 1,
      globalDailyCapMicroUsd: 2,
      globalMonthlyCapMicroUsd: 2,
    },
    userAllowance: { monthlyAnalyses: 1, monthlySpendCapMicroUsd: 2 },
  },
  Date.now(),
);
await publishOutbox(store, queue);

await runWorker(
  {
    workerId: 'sandbox-worker',
    store,
    queue,
    provider: new MockClipProvider({
      usage: { inputTokens: 0, outputTokens: 0, modelCostMicroUsd: 0, videoCostMicroUsd: 0 },
    }),
    retryBackoffMs: 1_000,
    onEvent: (event) => {
      console.log(JSON.stringify(event));
      if (event.type === 'job_finished') stop.abort();
    },
  },
  { idleMs: 100, signal: stop.signal },
);
