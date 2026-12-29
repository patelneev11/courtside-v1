import type { ChallengeFilters, ChallengeInput } from "../schemas/challenges.js";
import { ApiError } from "../schemas/auth.js";

export type Challenge = Omit<ChallengeInput, "clubId" | "city" | "state" | "description" | "badgeLabel"> & {
  id: string; clubId: string | null; city: string | null; state: string | null; createdAt: string;
  description: string | null; badgeLabel: string | null;
};
export type ChallengeSummary = Challenge & { participantCount: number; viewerJoined: boolean };
type Stored<T> = T | Promise<T>;

export function challengeStatus(challenge: Challenge, now: Date) {
  return now.getTime() >= Date.parse(challenge.endsAt) ? "ended" : now.getTime() < Date.parse(challenge.startsAt) ? "upcoming" : "active";
}

export interface ChallengeStore {
  list(actor: string, filters: ChallengeFilters, now: Date): Stored<ChallengeSummary[]>;
  get(id: string, actor: string): Stored<ChallengeSummary | undefined>;
  create(challenge: Challenge): Stored<Challenge>;
  join(id: string, actor: string, now: Date): Stored<void>;
  leave(id: string, actor: string): Stored<void>;
  participants(id: string): Stored<string[]>;
}

export class MemoryChallengeStore implements ChallengeStore {
  private readonly challenges = new Map<string, Challenge>();
  private readonly members = new Map<string, Set<string>>();

  private summary(challenge: Challenge, actor: string): ChallengeSummary {
    const players = this.members.get(challenge.id);
    return { ...challenge, participantCount: players?.size ?? 0, viewerJoined: players?.has(actor) ?? false };
  }

  list(actor: string, filters: ChallengeFilters, now: Date) {
    return [...this.challenges.values()].filter((row) => row.isPublished
      && (filters.clubId === undefined || row.clubId === filters.clubId)
      && (filters.city === undefined || (row.city === filters.city && row.state === filters.state))
      && (filters.metric === undefined || row.metric === filters.metric)
      && (filters.cadence === undefined || row.cadence === filters.cadence)
      && (filters.status === "all" || challengeStatus(row, now) === filters.status))
      .map((row) => this.summary(row, actor))
      .filter((row) => filters.joined === undefined || filters.joined === row.viewerJoined);
  }

  get(id: string, actor: string) {
    const row = this.challenges.get(id);
    return row?.isPublished ? this.summary(row, actor) : undefined;
  }

  create(challenge: Challenge) {
    this.challenges.set(challenge.id, challenge);
    return challenge;
  }

  join(id: string, actor: string, now: Date) {
    const challenge = this.get(id, actor);
    if (!challenge) throw new ApiError("CHALLENGE_NOT_FOUND");
    if (challengeStatus(challenge, now) === "ended") throw new ApiError("CHALLENGE_ENDED");
    if (challenge.viewerJoined) throw new ApiError("CHALLENGE_ALREADY_JOINED");
    const players = this.members.get(id) ?? new Set<string>();
    players.add(actor);
    this.members.set(id, players);
  }

  leave(id: string, actor: string) {
    if (!this.get(id, actor)) throw new ApiError("CHALLENGE_NOT_FOUND");
    if (!this.members.get(id)?.delete(actor)) throw new ApiError("CHALLENGE_NOT_JOINED");
  }

  participants(id: string) {
    return [...(this.members.get(id) ?? [])];
  }
}
