import { afterEach, expect, it, vi } from 'vitest';
import {
  CLIP_DEADLINE_MS,
  InMemoryClipUploads,
  InMemoryJobStore,
  InMemoryQueue,
  ProviderError,
  createClipApi,
  processDelivery,
  publishOutbox,
  type ClipJobView,
  type ClipUploadGrant,
} from '../../packages/ai-coach/src/index.js';
import { mockProvider, config } from './sandbox.js';

afterEach(() => vi.useRealTimers());

it.each([
  { name: 'first attempt', queueMs: 30_000, callMs: 89_000, retry: false, expectedMs: 119_000, status: 'succeeded' },
  { name: 'retry', queueMs: 10_000, callMs: 38_000, retry: true, expectedMs: 95_000, status: 'succeeded' },
  { name: 'deadline boundary', queueMs: 31_000, callMs: 89_000, retry: false, expectedMs: 120_000, status: 'expired' },
])('benchmarks admission through authorized polling: $name', async ({ name, queueMs, callMs, retry, expectedMs, status }) => {
  vi.useFakeTimers();
  const uploads = new InMemoryClipUploads(1_000);
  const subjects = { subject: () => config.subject };
  const store = new InMemoryJobStore({ ...subjects, upload: uploads.upload.bind(uploads) });
  const api = createClipApi({ store, uploads, subjects, termsFor: () => config.terms });
  const queue = new InMemoryQueue({ maxReceiveCount: 3, visibilityTimeoutSeconds: 1 });
  const session = { userId: 'bench-user' };
  const file = { contentType: 'video/mp4', sizeBytes: 1_000 };
  const { body: grant } = await api.presign(session, file);
  const { url, uploadId } = grant as ClipUploadGrant;
  expect(uploads.complete(url, { ...file, method: 'PUT', durationMs: 2_000 }, Date.now())).toBe(true);
  const admission = await api.admit(session, { idempotencyKey: 'benchmark', uploadId, statedInjuries: [] });
  expect(admission.status).toBe(202);
  const { jobId, admittedAt } = admission.body as ClipJobView;
  const first = await api.poll(session, jobId);
  expect(first.body).toMatchObject({ status: 'queued' });
  await publishOutbox(store, queue);
  await vi.advanceTimersByTimeAsync(queueMs);
  const backoffMs = 9_000;
  let attempts = 0;
  const runDelivery = async (elapsed: number) => {
    const delivery = await queue.receive();
    if (!delivery) throw new Error('expected queued clip');
    const processing = processDelivery({
      workerId: 'bench-worker', store, queue, retryBackoffMs: backoffMs, onEvent: () => {},
      provider: {
        mode: 'mock',
        async analyze(input) {
          const attempt = ++attempts;
          await new Promise<void>((resolve) => setTimeout(resolve, callMs));
          if (retry && attempt === 1) throw new ProviderError('sandbox_unavailable', true);
          return mockProvider.analyze(input);
        },
      },
    }, delivery);
    await vi.advanceTimersByTimeAsync(elapsed);
    await processing;
  };
  await runDelivery(callMs);
  if (retry) {
    await vi.advanceTimersByTimeAsync(backoffMs);
    await runDelivery(callMs);
  }
  const poll = await api.poll(session, jobId);
  const finished = poll.body as ClipJobView;
  const latency = finished.finishedAt! - admittedAt;
  console.log(`SLA benchmark (simulated): ${name}: ${latency} ms (${finished.status})`);
  expect(finished.status).toBe(status);
  expect(latency).toBe(expectedMs);
  if (status === 'succeeded') {
    expect(latency).toBeLessThan(CLIP_DEADLINE_MS);
    expect(finished.result?.strokes).not.toHaveLength(0);
  } else {
    expect(finished.failureReason).toBe('deadline_exceeded');
    expect(finished.result).toBeUndefined();
  }
});
