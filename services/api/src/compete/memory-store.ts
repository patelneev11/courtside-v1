import { randomUUID } from "node:crypto";
import { standingDelta } from "@courtside/competition";
import type { AccountRecord } from "../db/types.js";
import { ApiError } from "../schemas/auth.js";
import {
  authorizeReplay, dispatch, eligible, replayedRatingHistory, type Block, type CompeteTransaction, type Division, type Enrollment,
  type League, type Match, type Player, type Proposal, type SandboxEnrollmentPayments, type Score, type Standing,
  type Run, type TargetResolution,
} from "./domain.js";
import type { Action, CompeteStore, Result, SafetyTarget } from "./routes.js";

type EnrollmentRow = Enrollment & { playerId: string };
type Fixture = {
  players?: Player[];
  leagues?: (League & { divisions: Division[] })[];
  matches?: Match[];
  enrollments?: EnrollmentRow[];
  standings?: (Standing & { divisionId: string })[];
  runs?: Run[];
  bookings?: { id: string; ownerId: string; startsAt: string; endsAt: string }[];
  feed?: { kind: "feed_post" | "feed_comment"; id: string; userId: string; viewers: string[] }[];
};

export class MemoryCompeteStore implements CompeteStore {
  private fixtures: Required<Fixture>;
  private proposals = new Map<string, Proposal>();
  private scores = new Map<string, Score[]>();
  private blocks = new Map<string, (Block & { contexts: SafetyTarget[] })[]>();
  private reports = new Map<string, { actor: string; target: TargetResolution; reason: string; details?: string }>();
  private outcomes = new Map<string, { fingerprint: string; outcome: Result }>();
  private enrollmentIntents = new Map<string, string>();
  private tail = Promise.resolve();

  constructor(fixture: Fixture = {}, private readonly payments?: SandboxEnrollmentPayments) {
    this.fixtures = structuredClone({
      players: [], leagues: [], matches: [], enrollments: [], standings: [], runs: [], bookings: [], feed: [], ...fixture,
    });
  }

  confirmedMatches() {
    return this.fixtures.matches.filter((match) => match.status === "confirmed");
  }

  hasBlock(a: string, b: string) {
    return !!this.blocks.get(a)?.some((row) => row.blockedId === b) || !!this.blocks.get(b)?.some((row) => row.blockedId === a);
  }

  async execute(account: AccountRecord, action: Action): Promise<Result> {
    const run = this.tail.then(async () => {
      const tx = this.transaction();
      await eligible(account, action, tx);
      const idempotency = action.idempotency;
      if (!idempotency) return dispatch(tx, account.id, action, this.payments, this.enrollmentIntents.get(action.ids[1]));
      const key = JSON.stringify([account.id, idempotency.scope, idempotency.key]);
      const existing = this.outcomes.get(key);
      if (existing) {
        const outcome = await authorizeReplay(tx, account.id, action, existing.outcome);
        if (existing.fingerprint !== idempotency.fingerprint) throw new ApiError("IDEMPOTENCY_CONFLICT");
        return outcome;
      }
      const snapshot = structuredClone({
        fixtures: this.fixtures, proposals: this.proposals, scores: this.scores, blocks: this.blocks, reports: this.reports,
      });
      try {
        const { paymentIntentId, ...outcome } = await dispatch(tx, account.id, action, this.payments);
        if (action.name === "enroll" && paymentIntentId) this.enrollmentIntents.set((outcome.body as { id: string }).id, paymentIntentId);
        this.outcomes.set(key, { fingerprint: idempotency.fingerprint, outcome: structuredClone(outcome) });
        return outcome;
      } catch (error) {
        this.fixtures = snapshot.fixtures;
        this.proposals = snapshot.proposals;
        this.scores = snapshot.scores;
        this.blocks = snapshot.blocks;
        this.reports = snapshot.reports;
        throw error;
      }
    });
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  private transaction(): CompeteTransaction {
    const data = this.fixtures;
    const blocked = (a: string, b: string) => !!this.blocks.get(a)?.some((row) => row.blockedId === b);
    const tx: CompeteTransaction = {
      player: async (id) => data.players.find((row) => row.id === id),
      blocked: async (a, b) => this.hasBlock(a, b),
      canAccessProfile: async (actor, target, reporting) => !blocked(target, actor) && (reporting || !blocked(actor, target))
        && !!data.players.find((row) => row.id === target && row.adult) && data.matches.some((row) =>
          (row.playerAId === actor && row.playerBId === target) || (row.playerBId === actor && row.playerAId === target)),
      persistCurrentRating: async () => {},
      leagues: async () => data.leagues.map(({ id, name, city, state, startsAt, endsAt, currency, feeCents }) =>
        ({ id, name, city, state, startsAt, endsAt, currency, feeCents })),
      divisions: async (leagueId) => data.leagues.find((row) => row.id === leagueId)?.divisions ?? [],
      enrollments: async (leagueId, playerId) => data.enrollments.filter((row) => row.playerId === playerId
        && data.leagues.find((l) => l.id === leagueId)?.divisions.some((d) => d.id === row.divisionId)),
      enrollmentCount: async (divisionId) => data.enrollments.filter((row) =>
        row.divisionId === divisionId && ["pending", "confirmed"].includes(row.status)).length,
      enroll: async (divisionId, playerId, status, id) => {
        const enrollment = { id, divisionId, playerId, status };
        data.enrollments.push(enrollment);
        return enrollment;
      },
      updateEnrollment: async (id, playerId, status) => {
        const row = data.enrollments.find((row) => row.id === id && row.playerId === playerId && row.status === "pending");
        if (row) row.status = status;
      },
      standings: async (divisionId) => data.standings.filter((row) => row.divisionId === divisionId),
      addStanding: async (divisionId, playerId, sets, playerA, won) => {
        let row = data.standings.find((item) => item.divisionId === divisionId && item.playerId === playerId);
        if (!row) {
          row = { divisionId, playerId, wins: 0, losses: 0, forfeits: 0, points: 0, setsWon: 0, setsLost: 0, gamesWon: 0, gamesLost: 0 };
          data.standings.push(row);
        }
        const delta = standingDelta(sets, playerA, won);
        for (const key of Object.keys(delta) as (keyof typeof delta)[]) row[key] += delta[key];
      },
      matches: async (playerId) => data.matches.filter((row) => row.playerAId === playerId || row.playerBId === playerId),
      match: async (id) => data.matches.find((row) => row.id === id),
      createMatch: async (a, b) => {
        const row: Match = {
          id: randomUUID(), source: "gauntlet", divisionId: null, playerAId: a, playerBId: b, status: "unscheduled",
          scheduledStartsAt: null, scheduledEndsAt: null, courtBookingId: null, winnerId: null, confirmedAt: null,
          windowStartsAt: null, windowEndsAt: null,
        };
        data.matches.push(row);
        return row;
      },
      updateMatch: async (row) => { data.matches[data.matches.findIndex((item) => item.id === row.id)] = row; },
      proposal: async (matchId) => this.proposals.get(matchId) ?? null,
      propose: async (matchId, actor, input) => {
        this.proposals.set(matchId, { ...input, id: randomUUID(), proposedByUserId: actor });
      },
      acceptProposal: async (matchId) => {
        const proposal = this.proposals.get(matchId)!;
        const row = data.matches.find((item) => item.id === matchId)!;
        Object.assign(row, { status: "scheduled", scheduledStartsAt: new Date(proposal.startsAt),
          scheduledEndsAt: new Date(proposal.endsAt), courtBookingId: proposal.bookingId ?? null });
        this.proposals.delete(matchId);
      },
      reports: async (matchId) => this.scores.get(matchId) ?? [],
      reportScore: async (matchId, actor, _winner, sets) => {
        const reportedAt = new Date();
        this.scores.set(matchId, [...(this.scores.get(matchId) ?? []), {
          reportedAt, reportedByUserId: actor, sets, confirmBy: new Date(+reportedAt + 48 * 60 * 60 * 1000),
        }]);
        this.proposals.delete(matchId);
      },
      bookingMatches: async (id, ownerId, start, end) => data.bookings.some((row) =>
        row.id === id && row.ownerId === ownerId && row.startsAt <= start && row.endsAt >= end),
      runs: async (playerId) => data.runs.filter((row) => playerId === undefined || row.playerId === playerId),
      startRun: async (playerId) => {
        const now = new Date();
        const row: Run = {
          id: randomUUID(), playerId, status: "matching", currentMatchId: null, completedMatches: 0, createdAt: now, updatedAt: now,
        };
        data.runs.push(row);
        return row;
      },
      updateRun: async (row) => {
        row.updatedAt = new Date();
        data.runs[data.runs.findIndex((item) => item.id === row.id)] = row;
      },
      ratingMatches: async () => data.matches.flatMap((row) =>
        row.status === "confirmed" && row.winnerId && row.confirmedAt
          ? [{ id: row.id, a: row.playerAId, b: row.playerBId, winner: row.winnerId, at: row.confirmedAt }] : [])
        .sort((a, b) => +a.at - +b.at || a.id.localeCompare(b.id)),
      confirmationTime: async () => new Date(data.matches.reduce((time, row) =>
        Math.max(time, row.confirmedAt ? +row.confirmedAt + 1 : time), Date.now())),
      persistRating: async () => {},
      ratingHistory: (actor, page) => replayedRatingHistory(tx, actor, page),
      blocks: async (actor) => this.blocks.get(actor) ?? [],
      addBlock: async (actor, target, context) => {
        const rows = this.blocks.get(actor) ?? [];
        const existing = rows.find((row) => row.blockedId === target);
        if (existing) existing.contexts.push(context);
        else rows.push({ blockedId: target, createdAt: new Date(), contexts: [context] });
        this.blocks.set(actor, rows);
      },
      blockContext: async (actor, { kind, id }) => this.blocks.get(actor)?.find((row) =>
        row.contexts.some((context) => context.kind === kind && context.id === id))?.blockedId,
      removeBlock: async (actor, target) => { this.blocks.set(actor, (this.blocks.get(actor) ?? []).filter((item) => item.blockedId !== target)); },
      feedTarget: async (actor, target, reporting) => {
        const item = data.feed.find((row) => row.kind === target.kind && row.id === target.id && row.viewers.includes(actor));
        if (item && !blocked(item.userId, actor) && (reporting || !blocked(actor, item.userId))) return item.userId;
      },
      safetyReport: async (actor, target, reason, details) => {
        const id = randomUUID();
        this.reports.set(id, { actor, target, reason, details });
        return id;
      },
    };
    return tx;
  }
}
