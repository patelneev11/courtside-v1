import type { Usage } from '../admission.js';
import { addLedgerAmounts } from '../ledger-math.js';
import type { ClipAnalysisJob } from '../schema.js';

export const isTerminal = ({ status }: ClipAnalysisJob) => status === 'succeeded' || status === 'failed' || status === 'expired';

/** Reservation and quota are carried by the job row; call entries keep actual spend by UTC period. */
export class ReservationLedger {
  private readonly calls = new Map<string, Map<number, { recordedAt: number; costMicroUsd: number; settled: boolean }>>();

  commit(job: ClipAnalysisJob, attempt: number, now: number) {
    const committed = addLedgerAmounts(job.committedMicroUsd, job.worstCaseCallMicroUsd);
    let calls = this.calls.get(job.id);
    if (!calls) this.calls.set(job.id, calls = new Map());
    calls.set(attempt, { recordedAt: now, costMicroUsd: job.worstCaseCallMicroUsd, settled: false });
    job.committedMicroUsd = committed;
  }

  settle(job: ClipAnalysisJob, attempt: number, actualCostMicroUsd: number): boolean {
    if (!Number.isSafeInteger(actualCostMicroUsd) || actualCostMicroUsd < 0) return false;
    const call = this.calls.get(job.id)?.get(attempt);
    if (!call || call.settled) return false;
    const otherCosts = job.committedMicroUsd - call.costMicroUsd;
    call.costMicroUsd = actualCostMicroUsd;
    call.settled = true;
    job.committedMicroUsd = addLedgerAmounts(otherCosts, actualCostMicroUsd);
    return true;
  }

  usage(jobs: Iterable<ClipAnalysisJob>, userId: string, now: number): Usage {
    const day = new Date(now).toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    const usage: Usage = {
      userAnalysesThisMonth: 0,
      userSpendThisMonthMicroUsd: 0,
      globalSpendTodayMicroUsd: 0,
      globalSpendThisMonthMicroUsd: 0,
    };
    const addSpend = (own: boolean, recorded: string, cost: number) => {
      if (!recorded.startsWith(month)) return;
      usage.globalSpendThisMonthMicroUsd = addLedgerAmounts(usage.globalSpendThisMonthMicroUsd, cost);
      if (recorded.startsWith(day)) usage.globalSpendTodayMicroUsd = addLedgerAmounts(usage.globalSpendTodayMicroUsd, cost);
      if (own) usage.userSpendThisMonthMicroUsd = addLedgerAmounts(usage.userSpendThisMonthMicroUsd, cost);
    };
    for (const job of jobs) {
      const own = job.userId === userId;
      if (own && new Date(job.admittedAt).toISOString().startsWith(month)) {
        usage.userAnalysesThisMonth = addLedgerAmounts(usage.userAnalysesThisMonth, 1);
      }
      if (!isTerminal(job) && now < job.deadlineAt) {
        addSpend(own, day, Math.max(0, job.reservedMicroUsd - job.committedMicroUsd));
      }
      for (const call of this.calls.get(job.id)?.values() ?? []) {
        addSpend(own, new Date(call.recordedAt).toISOString(), call.costMicroUsd);
      }
    }
    return usage;
  }
}
