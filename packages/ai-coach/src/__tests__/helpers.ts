import type { AdmissionTerms } from '../admission.js';
import type { CallUsage, ClipProvider, CoachEvent, ProviderInput } from '../ports.js';
import type { SubjectRecord, UploadRecord } from '../records.js';
import { describeMessage } from '../redact.js';
import { MockClipProvider } from '../sandbox/provider.js';
import { InMemoryQueue } from '../sandbox/queue.js';
import { InMemoryJobStore } from '../sandbox/store.js';
import type { WorkerDeps } from '../worker.js';

export const NOW = Date.UTC(2030, 0, 15, 12);

export const usage: CallUsage = { inputTokens: 10, outputTokens: 20, modelCostMicroUsd: 30, videoCostMicroUsd: 10 };

export const terms = (
  limits: Partial<AdmissionTerms['limits']> = {},
  userAllowance: Partial<AdmissionTerms['userAllowance']> = {},
): AdmissionTerms => ({
  limits: {
    maxClipBytes: 10_000,
    maxClipDurationMs: 10_000,
    maxInputTokens: 1_000,
    maxOutputTokens: 500,
    worstCaseCallMicroUsd: 100,
    globalDailyCapMicroUsd: 100_000,
    globalMonthlyCapMicroUsd: 1_000_000,
    ...limits,
  },
  userAllowance: { monthlyAnalyses: 10, monthlySpendCapMicroUsd: 10_000, ...userAllowance },
});

export const request = (overrides: Record<string, unknown> = {}) => ({
  idempotencyKey: 'key-1',
  uploadId: 'upload-1',
  statedInjuries: [] as string[],
  ...overrides,
});

export const adult: SubjectRecord = {
  ageYears: 30,
  consent: { version: 'consent-v1', healthData: true, video: true },
  verifiedParentalConsent: false,
};

export const uploadRecord = (overrides: Partial<UploadRecord> = {}): UploadRecord => ({
  uploadId: 'upload-1',
  ownerUserId: 'user-1',
  sizeBytes: 5_000,
  durationMs: 3_000,
  uploadCompletedAt: NOW,
  ...overrides,
});

export const newStore = ({
  subject = adult as unknown,
  uploads = [uploadRecord(), uploadRecord({ uploadId: 'upload-2', ownerUserId: 'user-2' }),
    uploadRecord({ uploadId: 'upload-3' }), uploadRecord({ uploadId: 'upload-4' })] as unknown[],
} = {}) => {
  let sequence = 0;
  return new InMemoryJobStore({
    subject: () => subject as Record<string, unknown> | undefined,
    upload: async (uploadId) => uploads.find((upload) => (upload as UploadRecord).uploadId === uploadId),
  }, () => `job-${++sequence}`);
};

export const mock = new MockClipProvider({ usage });

export const provider = (analyze: (input: ProviderInput) => ReturnType<ClipProvider['analyze']>): ClipProvider => ({
  mode: 'mock',
  analyze,
});

export function setup(clipProvider: ClipProvider = mock, subject: SubjectRecord = adult) {
  const events: CoachEvent[] = [];
  const store = newStore({ subject });
  const queue = new InMemoryQueue({
    maxReceiveCount: 3,
    visibilityTimeoutSeconds: 30,
    onDeadLetter: (body) => events.push({ type: 'dead_letter', ...describeMessage(body) }),
  });
  const deps: WorkerDeps = {
    workerId: 'worker-1',
    store,
    queue,
    provider: clipProvider,
    retryBackoffMs: 2_000,
    onEvent: (event) => events.push(event),
  };
  return { store, queue, deps, events };
}
