import type { ChallengeFilters } from "../schemas/challenges.js";
import { ApiError } from "../schemas/auth.js";
import { challengeTypes, scoringRules, type ChallengeType } from "../scoring.js";

export type Challenge = {
  id: string; name: string; type: ChallengeType; window: "weekly" | "monthly" | "custom";
  startsAt: string; endsAt: string;
} & ({ scope: "public" } | { scope: "city"; city: string; state: string }
  | { scope: "club"; clubId: string } | { scope: "court"; clubId: string; courtName: string });
export type Enrollment = { challengeId: string; joinedAt: string };
type Stored<T> = T | Promise<T>;

export function challengeView(challenge: Challenge, now: Date) {
  return { ...challenge, unit: scoringRules[challenge.type].unit,
    status: now.getTime() >= Date.parse(challenge.endsAt) ? "ended"
      : now.getTime() < Date.parse(challenge.startsAt) ? "upcoming" : "active" };
}

export function challengeType(metric: string, clubId: string | null): ChallengeType | undefined {
  if (metric === "court_hours") return clubId ? "club_hours" : "court_time_minutes";
  if (metric === "sessions") return "sessions_count";
  if (metric === "matches_won") return "verified_wins";
  return challengeTypes.find((type) => type === metric && (type !== "club_hours" || clubId !== null));
}

export function matchesChallenge(challenge: Challenge, filters: ChallengeFilters, now: Date) {
  return (!filters.scope || challenge.scope === filters.scope) && (!filters.type || challenge.type === filters.type)
    && (!filters.window || challenge.window === filters.window)
    && (!filters.status || challengeView(challenge, now).status === filters.status);
}

export interface ChallengeStore {
  list(filters: ChallengeFilters, now: Date): Stored<Challenge[]>;
  get(id: string): Stored<Challenge | undefined>;
  enrollment(id: string, actor: string): Stored<Enrollment | undefined>;
  join(id: string, actor: string, now: Date): Stored<Enrollment>;
  leave(id: string, actor: string): Stored<void>;
  participants(id: string): Stored<{ playerId: string; joinedAt: Date }[]>;
}

export class MemoryChallengeStore implements ChallengeStore {
  private readonly challenges: Map<string, Challenge>;
  private readonly members = new Map<string, Map<string, Date>>();

  constructor(challenges: Challenge[] = []) {
    this.challenges = new Map(challenges.map((row) => [row.id, row]));
  }

  list(filters: ChallengeFilters, now: Date) {
    return [...this.challenges.values()].filter((row) => matchesChallenge(row, filters, now));
  }

  get(id: string) { return this.challenges.get(id); }

  enrollment(id: string, actor: string) {
    const joinedAt = this.members.get(id)?.get(actor);
    return joinedAt && { challengeId: id, joinedAt: joinedAt.toISOString() };
  }

  join(id: string, actor: string, now: Date) {
    const challenge = this.get(id);
    if (!challenge) throw new ApiError("CHALLENGE_NOT_FOUND");
    if (challengeView(challenge, now).status === "ended") throw new ApiError("CHALLENGE_ENROLLMENT_CLOSED");
    const players = this.members.get(id) ?? new Map<string, Date>();
    const joinedAt = players.get(actor) ?? now;
    players.set(actor, joinedAt);
    this.members.set(id, players);
    return { challengeId: id, joinedAt: joinedAt.toISOString() };
  }

  leave(id: string, actor: string) {
    if (!this.get(id)) throw new ApiError("CHALLENGE_NOT_FOUND");
    this.members.get(id)?.delete(actor);
  }

  participants(id: string) {
    return [...(this.members.get(id) ?? [])].map(([playerId, joinedAt]) => ({ playerId, joinedAt }));
  }
}
