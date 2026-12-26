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
  const grant = await api.presign(session, file, 'benchmark-upload');
  if (!grant.ok) throw new Error(grant.code);
  expect(uploads.complete(grant.value.uploadUrl, { ...file, method: 'PUT', durationMs: 2_000 }, Date.now())).toBe(true);
  const admission = await api.admit(session, { uploadId: grant.value.id }, 'benchmark');
  if (!admission.ok) throw new Error(admission.code);
  const { jobId } = admission.value;
  const first = await api.poll(session, jobId);
  expect(first).toMatchObject({ ok: true, value: { status: 'queued' } });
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
  if (!poll.ok) throw new Error(poll.code);
  const finished = poll.value;
  const latency = Date.parse(finished.finishedAt!) - Date.parse(finished.admittedAt);
  console.log(`SLA benchmark (simulated): ${name}: ${latency} ms (${finished.status})`);
  expect(finished.status).toBe(status);
  expect(latency).toBe(expectedMs);
  if (status === 'succeeded') {
    expect(latency).toBeLessThan(CLIP_DEADLINE_MS);
    const feedback = await api.feedback(session, jobId);
    if (!feedback.ok) throw new Error(feedback.code);
    expect(feedback.value.result.strokes.length).toBeGreaterThan(0);
  } else {
    expect(finished.failureCode).toBe('DEADLINE_EXCEEDED');
    expect(await api.feedback(session, jobId)).toEqual({ ok: false, code: 'AI_COACH_FEEDBACK_UNAVAILABLE' });
  }
});
