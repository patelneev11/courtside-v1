// Sandbox-only run of one sample job; no SQS, Postgres or model adapters exist yet.
import { publishOutbox } from './publisher.js';
import { MockClipProvider } from './sandbox/provider.js';
import { InMemoryQueue } from './sandbox/queue.js';
import { InMemoryJobStore } from './sandbox/store.js';
import { runWorker } from './worker.js';

// Made-up server records; a real store reads these from the database.
const store = new InMemoryJobStore({
  subject: async () => ({
    ageYears: 30,
    consent: { version: 'sandbox', healthData: true, video: true },
    verifiedParentalConsent: false,
  }),
  upload: async () => ({
    uploadId: 'sample',
    ownerUserId: 'sandbox-user',
    sizeBytes: 1_000,
    durationMs: 2_000,
    uploadCompletedAt: 0,
  }),
});
const queue = new InMemoryQueue({ maxReceiveCount: 3, visibilityTimeoutSeconds: 1 });
const stop = new AbortController();

await store.admit(
  'sandbox-user',
  { idempotencyKey: 'sandbox-run', uploadId: 'sample', statedInjuries: [] },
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
