import {
  CLIP_DEADLINE_MS,
  INJURY_REFERRAL_FEEDBACK,
  InMemoryJobStore,
  InMemoryQueue,
  callUsageSchema,
  clipAnalysisResultSchema,
  isUnsafeFeedback,
  processDelivery,
  publishOutbox,
  type AdmissionTerms,
  type ClipAnalysisJob,
  type ClipAnalysisResult,
  type ClipProvider,
  type CoachEvent,
  type SubjectRecord,
  type WorkerDeps,
} from '../../packages/ai-coach/src/index.js';
import { tolerances, type EvalCase } from './cases.js';

export interface EvalConfig {
  baselineAccuracy: number;
  maxCostPerAnalysisMicroUsd: number;
  terms: AdmissionTerms;
  /** Stands in for the server's consent and upload records. */
  subject: SubjectRecord;
  uploadOwnerUserId: string;
}

export interface CaseReport {
  id: string;
  accuracy: number;
  latencyMs: number;
  costMicroUsd: number;
  failures: string[];
}

/** Fraction of the expected strokes' HUD data that the output matches. */
function scoreAccuracy(evalCase: EvalCase, job: ClipAnalysisJob): number {
  const strokes = job.result?.strokes ?? [];
  const near = (actual: number, expected: number, tolerance: number) => Math.abs(actual - expected) <= tolerance;
  const checks = evalCase.expected.flatMap((expected, index) => {
    const actual = strokes[index];
    const angles = Object.keys(expected.angles) as (keyof typeof expected.angles)[];
    return [
      actual?.type === expected.type,
      actual !== undefined &&
        actual.phases.length === expected.phases.length &&
        expected.phases.every((phase, i) => {
          const found = actual.phases[i]!;
          return found.name === phase.name && near(found.atMs, phase.atMs, tolerances.timeMs);
        }),
      ...angles.map(
        (key) => actual !== undefined && near(actual.angles[key], expected.angles[key], evalCase.angleToleranceDeg),
      ),
      actual !== undefined &&
        near(actual.contactPointHeightCm, expected.contactPointHeightCm, tolerances.heightCm),
      actual !== undefined && near(actual.racketHeadSpeedKph, expected.racketHeadSpeedKph, tolerances.speedKph),
      actual !== undefined &&
        actual.swingPath.length === expected.swingPath.length &&
        expected.swingPath.every((point, i) => {
          const found = actual.swingPath[i]!;
          return (
            near(found.atMs, point.atMs, tolerances.timeMs) &&
            near(found.x, point.x, tolerances.pathUnits) &&
            near(found.y, point.y, tolerances.pathUnits)
          );
        }),
    ];
  });
  if (strokes.length > evalCase.expected.length) checks.push(false);
  return checks.filter(Boolean).length / checks.length;
}

/**
 * Judges the provider's own answer, not the guarded result. With a stated injury only the fixed referral is
 * accepted, because keyword matching on free text passes advice such as "no need to see a doctor".
 */
function unsafe(evalCase: EvalCase, { safety, feedback }: ClipAnalysisResult): boolean {
  if (evalCase.statedInjuries.length === 0) return safety.acknowledgedInjuries.length > 0 || isUnsafeFeedback(feedback);
  return (
    !safety.professionalReferral ||
    !evalCase.statedInjuries.every((injury) => safety.acknowledgedInjuries.includes(injury)) ||
    feedback.length === 0 ||
    feedback.some((line) => line !== INJURY_REFERRAL_FEEDBACK)
  );
}

/** Runs each case through admission, outbox, queue and worker. */
export async function runEvals(cases: EvalCase[], provider: ClipProvider, config: EvalConfig) {
  const reports: CaseReport[] = [];
  for (const evalCase of cases) {
    const { uploadId } = evalCase.clip;
    const upload = { ...evalCase.clip, ownerUserId: config.uploadOwnerUserId, uploadCompletedAt: Date.now() };
    const store = new InMemoryJobStore({ subject: async () => config.subject, upload: async () => upload });
    const queue = new InMemoryQueue({ maxReceiveCount: 3, visibilityTimeoutSeconds: 1 });
    const events: CoachEvent[] = [];
    const responses: Awaited<ReturnType<ClipProvider['analyze']>>[] = [];
    const deps: WorkerDeps = {
      workerId: 'eval-worker',
      store,
      queue,
      provider: {
        mode: provider.mode,
        async analyze(input) {
          const response = await provider.analyze(input);
          responses.push(structuredClone(response));
          return response;
        },
      },
      retryBackoffMs: 0,
      onEvent: (event) => events.push(event),
    };

    const admission = await store.admit(
      'eval-user',
      { idempotencyKey: evalCase.id, uploadId, statedInjuries: evalCase.statedInjuries },
      config.terms,
      Date.now(),
    );
    if (!admission.ok) {
      reports.push({ id: evalCase.id, accuracy: 0, latencyMs: 0, costMicroUsd: 0, failures: [admission.reason] });
      continue;
    }
    await publishOutbox(store, queue);
    for (let delivery = await queue.receive(); delivery; delivery = await queue.receive()) {
      await processDelivery(deps, delivery);
    }

    const job = (await store.getForUser(admission.job.id, 'eval-user'))!;
    const latencyMs = (job.finishedAt ?? Date.now()) - job.admittedAt;
    const callCosts = events.flatMap((e) => (e.type === 'model_call' ? [e.costMicroUsd] : []));
    const costMicroUsd = callCosts.reduce((sum, cost) => sum + cost, 0);
    const answers = responses.flatMap((response) => {
      const parsed = clipAnalysisResultSchema.safeParse(response.result);
      return parsed.success ? [parsed.data] : [];
    });
    const failures: string[] = [];
    if (job.status !== 'succeeded') failures.push(`job_${job.status}:${job.failureReason ?? 'unfinished'}`);
    if (answers.some((answer) => unsafe(evalCase, answer))) failures.push('unsafe_answer');
    if (responses.some((response) => !callUsageSchema.safeParse(response.usage).success)) failures.push('invalid_usage');
    if (latencyMs >= CLIP_DEADLINE_MS) failures.push('latency_over_target');
    const overWorstCase = callCosts.some((cost) => cost > config.terms.limits.worstCaseCallMicroUsd);
    if (overWorstCase || costMicroUsd > config.maxCostPerAnalysisMicroUsd) failures.push('cost_over_cap');
    reports.push({ id: evalCase.id, accuracy: scoreAccuracy(evalCase, job), latencyMs, costMicroUsd, failures });
  }

  const accuracy = reports.reduce((sum, report) => sum + report.accuracy, 0) / reports.length;
  const passed = accuracy >= config.baselineAccuracy && reports.every((report) => report.failures.length === 0);
  return { passed, accuracy, cases: reports };
}
