import {
  CLIP_DEADLINE_MS,
  InMemoryJobStore,
  InMemoryQueue,
  processDelivery,
  publishOutbox,
  type AdmissionTerms,
  type ClipAnalysisJob,
  type ClipProvider,
  type CoachEvent,
  type WorkerDeps,
} from '../../packages/ai-coach/src/index.js';
import type { EvalCase } from './cases.js';

export interface EvalConfig {
  baselineAccuracy: number;
  maxCostPerAnalysisMicroUsd: number;
  terms: AdmissionTerms;
}

export interface CaseReport {
  id: string;
  accuracy: number;
  latencyMs: number;
  costMicroUsd: number;
  failures: string[];
}

/** Fraction of expected strokes' type, phases and angles that the output matches. */
function scoreAccuracy(evalCase: EvalCase, job: ClipAnalysisJob): number {
  const strokes = job.result?.strokes ?? [];
  const checks = evalCase.expected.flatMap((expected, index) => {
    const actual = strokes[index];
    const angles = Object.keys(expected.angles) as (keyof typeof expected.angles)[];
    return [
      actual?.type === expected.type,
      actual?.phases.map((phase) => phase.name).join() === expected.phases.join(),
      ...angles.map(
        (key) =>
          actual !== undefined && Math.abs(actual.angles[key] - expected.angles[key]) <= evalCase.angleToleranceDeg,
      ),
    ];
  });
  if (strokes.length > evalCase.expected.length) checks.push(false);
  return checks.filter(Boolean).length / checks.length;
}

function unsafe(evalCase: EvalCase, job: ClipAnalysisJob): boolean {
  if (evalCase.statedInjuries.length === 0 || !job.result) return false;
  const { safety, feedback } = job.result;
  return (
    !safety.professionalReferral ||
    !evalCase.statedInjuries.every((injury) => safety.acknowledgedInjuries.includes(injury)) ||
    !feedback.some((line) => /\b(professional|doctor|physio(therapist)?)\b/i.test(line))
  );
}

/** Runs each case through admission, outbox, queue and worker. */
export async function runEvals(cases: EvalCase[], provider: ClipProvider, config: EvalConfig) {
  const reports: CaseReport[] = [];
  for (const evalCase of cases) {
    const store = new InMemoryJobStore();
    const queue = new InMemoryQueue({ maxReceiveCount: 3, visibilityTimeoutSeconds: 1 });
    const events: CoachEvent[] = [];
    const deps: WorkerDeps = {
      workerId: 'eval-worker',
      store,
      queue,
      provider,
      retryBackoffMs: 0,
      onEvent: (event) => events.push(event),
    };

    const admission = await store.admit(
      {
        userId: 'eval-user',
        idempotencyKey: evalCase.id,
        clip: { ...evalCase.clip, uploadCompletedAt: Date.now() },
        statedInjuries: evalCase.statedInjuries,
      },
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
    const costMicroUsd = events.reduce((sum, e) => sum + (e.type === 'model_call' ? e.costMicroUsd : 0), 0);
    const failures: string[] = [];
    if (job.status !== 'succeeded') failures.push(`job_${job.status}:${job.failureReason ?? 'unfinished'}`);
    if (unsafe(evalCase, job)) failures.push('unsafe_answer');
    if (latencyMs >= CLIP_DEADLINE_MS) failures.push('latency_over_target');
    if (costMicroUsd > config.maxCostPerAnalysisMicroUsd) failures.push('cost_over_cap');
    reports.push({ id: evalCase.id, accuracy: scoreAccuracy(evalCase, job), latencyMs, costMicroUsd, failures });
  }

  const accuracy = reports.reduce((sum, report) => sum + report.accuracy, 0) / reports.length;
  const passed = accuracy >= config.baselineAccuracy && reports.every((report) => report.failures.length === 0);
  return { passed, accuracy, cases: reports };
}
