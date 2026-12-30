const MINUTE_MS = 60_000;
const CHECK_INS_PER_COURT = 1;
const CHECK_IN_COURT_WINDOW_MS = 15 * MINUTE_MS;
const CHECK_INS_PER_PLAYER = 10;
const CHECK_IN_PLAYER_WINDOW_MS = 60 * MINUTE_MS;
const JOINS_PER_PLAYER = 20;
const JOIN_PLAYER_WINDOW_MS = 60 * MINUTE_MS;
const RUN_CREATIONS_PER_PLAYER = 5;
const RUN_CREATION_PLAYER_WINDOW_MS = 60 * MINUTE_MS;
const PREFERENCE_WRITES_PER_PLAYER = 20;
const PREFERENCE_WRITE_PLAYER_WINDOW_MS = 60 * MINUTE_MS;
const LEAVES_PER_PLAYER = 20;
const LEAVE_PLAYER_WINDOW_MS = 60 * MINUTE_MS;
const READS_PER_ROUTE = 60;
const READ_WINDOW_MS = MINUTE_MS;

type Quota = [key: string, count: number, windowMs: number];

function slidingBudget() {
  const attempts = new Map<string, { times: number[]; expiresAt: number }>();
  let sweepAt = 0;
  return (now: number, quotas: Quota[]) => {
    if (now >= sweepAt) {
      for (const [key, entry] of attempts) if (entry.expiresAt <= now) attempts.delete(key);
      sweepAt = now + MINUTE_MS;
    }
    const entries = quotas.map(([key, count, windowMs]) => {
      const times = (attempts.get(key)?.times ?? []).filter((time) => time > now - windowMs);
      return { key, times, windowMs, retry: times.length >= count ? times[0] + windowMs - now : 0 };
    });
    const retry = Math.max(...entries.map((entry) => entry.retry));
    if (retry) return Math.ceil(retry / 1000);
    for (const { key, times, windowMs } of entries) {
      attempts.set(key, { times: [...times, now], expiresAt: now + windowMs });
    }
    return 0;
  };
}

export function checkInBudget() {
  const take = slidingBudget();
  return (actorId: string, courtId: string, now: number) => take(now, [
    [`court:${actorId}:${courtId}`, CHECK_INS_PER_COURT, CHECK_IN_COURT_WINDOW_MS],
    [`player:${actorId}`, CHECK_INS_PER_PLAYER, CHECK_IN_PLAYER_WINDOW_MS],
  ]);
}

export function joinBudget() {
  const take = slidingBudget();
  return (actorId: string, now: number) => take(now, [
    [actorId, JOINS_PER_PLAYER, JOIN_PLAYER_WINDOW_MS],
  ]);
}

function singleBudget(count: number, windowMs: number) {
  const take = slidingBudget();
  return (key: string, now: number) => take(now, [[key, count, windowMs]]);
}

export const runCreationBudget = () => singleBudget(RUN_CREATIONS_PER_PLAYER, RUN_CREATION_PLAYER_WINDOW_MS);
export const preferenceWriteBudget = () => singleBudget(PREFERENCE_WRITES_PER_PLAYER, PREFERENCE_WRITE_PLAYER_WINDOW_MS);
export const leaveBudget = () => singleBudget(LEAVES_PER_PLAYER, LEAVE_PLAYER_WINDOW_MS);
export const readBudget = () => singleBudget(READS_PER_ROUTE, READ_WINDOW_MS);
