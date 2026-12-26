import { createHash } from "node:crypto";
import { algorithmVersion, applyElo, confidence, seedRating, validScore } from "@courtside/competition";
import type { AccountRecord } from "../db/types.js";
import { ApiError } from "../schemas/auth.js";
import { adultOnly, paginate, type Action, type Page, type Result, type SafetyTarget, type SetScore } from "./routes.js";

export type Player = { id: string; adult: boolean; displayName: string; band?: number; seed?: number; city?: string; state?: string };
export type League = { id: string; name: string; city: string; state: string; startsAt: Date; endsAt: Date; currency: string; feeCents: number };
export type Division = {
  id: string; name: string; capacity: number; levelMin: number; levelMax: number;
  format: string; junior: boolean; enrolling: boolean; feeCents?: number; currency?: string;
};
export type Enrollment = {
  id: string; divisionId: string; status: "pending" | "confirmed" | "cancelled" | "failed"; feeCents?: number; currency?: string;
  seasonInactive?: boolean;
};
export type Proposal = { id: string; proposedByUserId: string; startsAt: string; endsAt: string; bookingId?: string };
export type Score = { reportedByUserId: string; reportedAt: Date; sets: SetScore[]; confirmBy: Date };
export type Match = {
  id: string; source: "league" | "gauntlet" | "playoff"; divisionId: string | null; playerAId: string; playerBId: string;
  status: "unscheduled" | "scheduled" | "awaiting_confirmation" | "disputed" | "confirmed" | "forfeited";
  scheduledStartsAt: Date | null; scheduledEndsAt: Date | null; courtBookingId: string | null;
  winnerId: string | null; confirmedAt: Date | null;
  windowStartsAt: Date | null; windowEndsAt: Date | null;
};
export type Run = {
  id: string; playerId: string; status: "matching" | "in_progress" | "completed" | "cancelled";
  currentMatchId: string | null; completedMatches: number; createdAt: Date; updatedAt: Date;
  city?: string; state?: string;
};
export type Standing = {
  playerId: string; wins: number; losses: number; forfeits: number; points: number;
  setsWon: number; setsLost: number; gamesWon: number; gamesLost: number;
};
export type Block = { blockedId: string; createdAt: Date };
export type RatedMatch = { id: string; a: string; b: string; winner: string; at: Date };
export type RatingEntry = {
  matchId: string; appliedAt: Date; algorithmVersion: string; ratingBefore: number;
  ratingAfter: number; confidence: ReturnType<typeof confidence>; ratedMatches: number;
};
export type TargetResolution = { userId: string; type: "profile" | "feed_post" | "feed_comment" | "match"; id: string };
export interface CompeteTransaction {
  player(id: string): Promise<Player | undefined>;
  blocked(a: string, b: string): Promise<boolean>;
  canAccessProfile(actor: string, target: string, reporting: boolean): Promise<boolean>;
  leagues(): Promise<League[]>;
  divisions(leagueId: string): Promise<Division[]>;
  enrollments(leagueId: string, playerId: string): Promise<Enrollment[]>;
  enrollmentCount(divisionId: string): Promise<number>;
  enroll(divisionId: string, playerId: string, status: Enrollment["status"], id: string): Promise<Enrollment | undefined>;
  updateEnrollment(id: string, playerId: string, status: Enrollment["status"]): Promise<void>;
  standings(divisionId: string): Promise<Standing[]>;
  addStanding(divisionId: string, playerId: string, sets: SetScore[], playerA: boolean, won: boolean): Promise<void>;
  matches(playerId: string): Promise<Match[]>;
  match(id: string, reporting?: boolean): Promise<Match | undefined>;
  createMatch(a: string, b: string): Promise<Match | undefined>;
  updateMatch(match: Match): Promise<void>;
  proposal(matchId: string, forAcceptance?: boolean): Promise<Proposal | null>;
  propose(matchId: string, actor: string, input: Omit<Proposal, "id" | "proposedByUserId">): Promise<void>;
  acceptProposal(matchId: string, proposalId: string): Promise<void>;
  reports(matchId: string): Promise<Score[]>;
  reportScore(matchId: string, actor: string, winner: string, sets: SetScore[], status: "pending" | "confirmed" | "disputed"): Promise<void>;
  bookingMatches(bookingId: string, ownerId: string, starts: string, ends: string): Promise<boolean>;
  runs(playerId?: string): Promise<Run[]>;
  startRun(playerId: string, locality?: Pick<Player, "city" | "state">): Promise<Run>;
  updateRun(run: Run): Promise<void>;
  ratingMatches(): Promise<RatedMatch[]>;
  confirmationTime(): Promise<Date>;
  persistRating(playerId: string, entry: RatingEntry): Promise<void>;
  persistCurrentRating(playerId: string, entry: RatingEntry): Promise<void>;
  ratingHistory(playerId: string, page: Page): Promise<unknown>;
  blocks(actor: string): Promise<Block[]>;
  addBlock(actor: string, target: string, context: SafetyTarget): Promise<void>;
  blockContext(actor: string, context: SafetyTarget): Promise<string | undefined>;
  removeBlock(actor: string, target: string): Promise<void>;
  feedTarget(actor: string, target: SafetyTarget, reporting: boolean): Promise<string | undefined>;
  safetyReport(actor: string, target: TargetResolution, reason: string, details?: string): Promise<string>;
}

export type EnrollmentPayment = {
  paymentState: "requires_action" | "processing" | "succeeded" | "failed" | "canceled";
  paymentAction: { clientSecret: string } | null;
  failureReason: "provider_rejected" | "payment_declined" | "card_expired" | null; retryable: boolean;
};
export interface SandboxEnrollmentPayments {
  state(paymentIntentId: string): Promise<EnrollmentPayment>;
  start(enrollmentId: string, currency: string, amountCents: number): Promise<EnrollmentPayment & { paymentIntentId: string }>;
}

export function pendingEnrollmentStatus(payment: EnrollmentPayment): Enrollment["status"] {
  if (payment.paymentState === "succeeded") return "confirmed";
  if (payment.paymentState === "failed" && !payment.retryable) return "failed";
  return payment.paymentState === "canceled" ? "cancelled" : "pending";
}

type ErrorCode = ConstructorParameters<typeof ApiError>[0];
function fail(code: ErrorCode): never { throw new ApiError(code); }
function stableId(scope: string, ...parts: string[]) {
  const hash = createHash("sha256").update(JSON.stringify([scope, ...parts])).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
export const blockId = (actor: string, target: string) => stableId("courtside-block", actor, target);
export const compareId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
const ok = (body: unknown, status = 200, location?: string): Result => ({ status, body, location });
const matchActors = (match: Match) => [match.playerAId, match.playerBId];

export async function eligible(actor: AccountRecord, action: Action, tx: CompeteTransaction) {
  if (!["leagues", "divisions", "blocks", "block", "unblock", "report"].includes(action.name)
      && !actor.roles.includes("player")) fail("FORBIDDEN");
  if (adultOnly.has(action.name)) {
    if (actor.isMinor) fail("MINOR_COMPETITION_RESTRICTED");
    if (!(await tx.player(actor.id))?.adult) fail("AGE_INELIGIBLE");
  }
}

export async function visibleMatch(tx: CompeteTransaction, actor: string, match: Match | undefined, reporting = false) {
  return !!match && matchActors(match).includes(actor)
    && (reporting || (!!(await tx.player(match.playerAId))?.adult && !!(await tx.player(match.playerBId))?.adult
      && !(await tx.blocked(match.playerAId, match.playerBId))));
}

async function matchResponse(tx: CompeteTransaction, match: Match) {
  const proposal = await tx.proposal(match.id);
  const reports = await tx.reports(match.id);
  const player = async (userId: string) => ({ userId, displayName: (await tx.player(userId))?.displayName ?? "Player" });
  const result = match.winnerId && match.confirmedAt && ["confirmed", "forfeited"].includes(match.status)
    ? {
      winnerUserId: match.winnerId, resolvedAt: match.confirmedAt,
      resolution: match.status === "forfeited" ? "forfeit"
        : reports.length === 2 && JSON.stringify(reports[0].sets) === JSON.stringify(reports[1].sets)
          && validScore(reports[0].sets) === (match.winnerId === match.playerAId ? "a" : "b")
          ? "dual_confirmation" : "authorized_review",
      sets: match.status === "forfeited" ? [] : reports.find(({ sets }) =>
        validScore(sets) === (match.winnerId === match.playerAId ? "a" : "b"))?.sets ?? [],
    } : null;
  return {
    id: match.id, source: match.source === "playoff" ? "league" : match.source,
    playerA: await player(match.playerAId), playerB: await player(match.playerBId),
    status: match.status, scheduledStartsAt: match.scheduledStartsAt, scheduledEndsAt: match.scheduledEndsAt,
    scheduleProposal: proposal && {
      id: proposal.id, proposedByUserId: proposal.proposedByUserId, startsAt: proposal.startsAt, endsAt: proposal.endsAt,
    },
    scoreReports: reports.map(({ reportedByUserId, reportedAt, sets }) => ({ reportedByUserId, reportedAt, sets })),
    result,
  };
}

async function ratings(tx: CompeteTransaction) {
  const values = new Map<string, { rating: number; entries: RatingEntry[] }>();
  const get = async (id: string) => {
    const existing = values.get(id);
    if (existing) return existing;
    const player = await tx.player(id);
    const value = { rating: player?.seed ?? seedRating(player?.band), entries: [] as RatingEntry[] };
    values.set(id, value);
    return value;
  };
  for (const match of await tx.ratingMatches()) {
    const a = await get(match.a);
    const b = await get(match.b);
    const [afterA, afterB] = applyElo(a.rating, b.rating, match.winner === match.a);
    for (const [player, ratingAfter] of [[a, afterA], [b, afterB]] as const) {
      const ratedMatches = player.entries.length + 1;
      player.entries.push({
        matchId: match.id, appliedAt: match.at, algorithmVersion, ratingBefore: player.rating, ratingAfter,
        ratedMatches, confidence: confidence(ratedMatches),
      });
      player.rating = ratingAfter;
    }
  }
  return { get, values };
}

export async function replayedRatingHistory(tx: CompeteTransaction, actor: string, page: Page) {
  const rating = await (await ratings(tx)).get(actor);
  return {
    courtsideRating: rating.rating, ratingConfidence: confidence(rating.entries.length),
    ...paginate(rating.entries.toReversed(), page),
  };
}

export async function persistReplayedRatings(tx: CompeteTransaction) {
  const { values } = await ratings(tx);
  for (const [playerId, { entries }] of values) {
    for (const entry of entries) await tx.persistRating(playerId, entry);
    if (entries.length) await tx.persistCurrentRating(playerId, entries[entries.length - 1]);
  }
}

async function cancelDisputedRuns(tx: CompeteTransaction, match: Match) {
  if (match.source !== "gauntlet") return;
  for (const playerId of matchActors(match)) {
    const run = (await tx.runs(playerId)).find((item) => item.currentMatchId === match.id && item.status === "in_progress");
    if (run) await tx.updateRun({ ...run, status: "cancelled" });
  }
}

async function targetResolution(tx: CompeteTransaction, actor: string, target: SafetyTarget, reporting: boolean): Promise<TargetResolution> {
  const { kind, id } = target;
  if (kind === "profile") {
    if (id === actor || !await tx.canAccessProfile(actor, id, reporting)) fail("SAFETY_TARGET_NOT_FOUND");
    return { type: "profile", id, userId: id };
  }
  if (kind === "feed_post" || kind === "feed_comment") {
    const userId = await tx.feedTarget(actor, target, reporting);
    if (!userId || userId === actor) fail("SAFETY_TARGET_NOT_FOUND");
    return { type: kind, id, userId };
  }
  const matchId = kind === "match" ? id : (await tx.runs(actor)).find((run) => run.id === id)?.currentMatchId;
  const match = matchId ? await tx.match(matchId, reporting) : undefined;
  if (!match || !(await visibleMatch(tx, actor, match, reporting))) fail("SAFETY_TARGET_NOT_FOUND");
  return { type: "match", id: match.id, userId: matchActors(match).find((playerId) => playerId !== actor)! };
}

export async function authorizeReplay(tx: CompeteTransaction, actor: string, action: Action, response: Result) {
  const [id] = action.ids;
  if (["propose", "accept", "score"].includes(action.name) && !await visibleMatch(tx, actor, await tx.match(id))) {
    fail("MATCH_NOT_FOUND");
  }
  if (action.name === "startRun" || action.name === "cancelRun") {
    const run = (await tx.runs(actor)).find((run) => run.id === (response.body as { id: string }).id);
    const { currentMatchId } = response.body as { currentMatchId: string | null };
    if (!run || (action.name === "cancelRun" && run.currentMatchId && !await visibleMatch(tx, actor, await tx.match(run.currentMatchId)))) {
      fail("GAUNTLET_RUN_NOT_FOUND");
    }
    if (action.name === "startRun" && currentMatchId && !await visibleMatch(tx, actor, await tx.match(currentMatchId))) {
      return { ...response, body: publicRun({ ...run, currentMatchId: null }) };
    }
  }
  if (action.name === "enroll" && !(await tx.enrollments(id, actor)).some((item) => item.id === (response.body as { id: string }).id)) {
    fail("LEAGUE_ENROLLMENT_NOT_FOUND");
  }
  if (action.name === "report") await targetResolution(tx, actor, action.input.target, true);
  if (action.name === "block" && !await tx.blockContext(actor, action.input)) fail("SAFETY_TARGET_NOT_FOUND");
  return response;
}

export async function dispatch(
  tx: CompeteTransaction, actor: string, action: Action, payments?: SandboxEnrollmentPayments, paymentIntentId?: string,
): Promise<Result & { paymentIntentId?: string }> {
  const [id, secondId] = action.ids;
  const { page } = action;
  const current = new Date();
  const league = async () => (await tx.leagues()).find((row) => row.id === id) ?? fail("LEAGUE_NOT_FOUND");
  const match = async () => {
    const value = await tx.match(id);
    if (!value || !await visibleMatch(tx, actor, value)) fail("MATCH_NOT_FOUND");
    return value;
  };
  const ownedRun = async () => {
    const value = (await tx.runs(actor)).find((row) => row.id === id);
    if (!value || (value.currentMatchId && !await visibleMatch(tx, actor, await tx.match(value.currentMatchId)))) {
      fail("GAUNTLET_RUN_NOT_FOUND");
    }
    return value;
  };
  const enrollmentBody = async (row: Enrollment, feeCents: number, currency: string, create = false) => {
    let payment: EnrollmentPayment | { paymentState: "not_required"; paymentAction: null; failureReason: null; retryable: false } =
      { paymentState: "not_required", paymentAction: null, failureReason: null, retryable: false };
    if (feeCents && !create && !paymentIntentId && row.status === "confirmed") {
      payment = { paymentState: "succeeded", paymentAction: null, failureReason: null, retryable: false };
    } else if (feeCents) {
      if (!payments) fail("BOOKING_PROVIDER_UNAVAILABLE");
      try {
        if (create) {
          const { paymentIntentId: intent, ...state } = await payments.start(row.id, currency, feeCents);
          paymentIntentId = intent;
          payment = state;
        } else {
          if (!paymentIntentId) fail("BOOKING_PROVIDER_UNAVAILABLE");
          payment = await payments.state(paymentIntentId);
        }
      } catch { fail("BOOKING_PROVIDER_UNAVAILABLE"); }
      const status = row.status === "pending" ? pendingEnrollmentStatus(payment) : row.status;
      if (status !== row.status) {
        await tx.updateEnrollment(row.id, actor, status);
        row = { ...row, status };
      }
    }
    return { id: row.id, divisionId: row.divisionId, status: row.status, leagueId: id,
      pricing: { currency: currency.toUpperCase(), subtotalCents: feeCents, feeCents: 0, totalCents: feeCents }, ...payment };
  };
  switch (action.name) {
    case "play": return ok({ leagues: "/api/v1/leagues", matches: "/api/v1/matches", gauntletRuns: "/api/v1/gauntlet/runs" });
    case "leagues": return ok(paginate((await tx.leagues()).filter((row) =>
      (!action.city || row.city.toLowerCase() === action.city.toLowerCase())
      && (!action.state || row.state.toLowerCase() === action.state.toLowerCase())).sort(compareId)
      .map((row) => ({ ...row, currency: row.currency.toUpperCase() })), page));
    case "divisions":
      await league();
      return ok(paginate((await tx.divisions(id)).sort(compareId).map(({ id, name }) => ({ id, name })), page));
    case "standings": {
      if (!(await tx.divisions(id)).some((row) => row.id === secondId && !row.junior)) fail("DIVISION_NOT_FOUND");
      if (!(await tx.enrollments(id, actor)).some((row) => row.divisionId === secondId && row.status === "confirmed")) fail("FORBIDDEN");
      const rows = (await tx.standings(secondId)).sort((a, b) => b.points - a.points || b.wins - a.wins
        || (b.setsWon - b.setsLost) - (a.setsWon - a.setsLost)
        || (b.gamesWon - b.gamesLost) - (a.gamesWon - a.gamesLost) || a.playerId.localeCompare(b.playerId));
      const visible = [];
      for (const row of rows) {
        const player = await tx.player(row.playerId);
        if (player?.adult && !await tx.blocked(actor, row.playerId)) {
          visible.push({ rank: visible.length + 1, displayName: player.displayName, wins: row.wins, losses: row.losses });
        }
      }
      return ok(paginate(visible, page));
    }
    case "enroll": {
      const row = await league();
      if ((await tx.enrollments(id, actor)).some((item) =>
        !item.seasonInactive && ["pending", "confirmed"].includes(item.status))) {
        fail("LEAGUE_ENROLLMENT_CONFLICT");
      }
      const enrolling = (await tx.divisions(id)).filter((division) => division.enrolling);
      const rating = (await (await ratings(tx)).get(actor)).rating;
      const level = 4 + (rating - 1500) / 200;
      const distance = (d: Division) => Math.max(d.levelMin - level, level - d.levelMax, 0);
      const candidates = enrolling.filter((d) => d.format === "singles" && !d.junior)
        .sort((a, b) => distance(a) - distance(b) || compareId(a, b));
      let division: Division | undefined;
      for (const candidate of candidates) {
        if (distance(candidate) !== distance(candidates[0])) break;
        if (await tx.enrollmentCount(candidate.id) < candidate.capacity) {
          division = candidate;
          break;
        }
      }
      if (!division) fail("LEAGUE_ENROLLMENT_UNAVAILABLE");
      const feeCents = division.feeCents ?? row.feeCents;
      const enrollmentId = stableId("courtside-enrollment", actor, division.id, action.idempotency?.key ?? "");
      const enrollment = await tx.enroll(division.id, actor, feeCents ? "pending" : "confirmed", enrollmentId);
      if (!enrollment) fail("LEAGUE_ENROLLMENT_CONFLICT");
      const body = await enrollmentBody(enrollment, feeCents, division.currency ?? row.currency, true);
      return { ...ok(body, 201, `/api/v1/leagues/${id}/enrollments/${enrollment.id}`), paymentIntentId };
    }
    case "enrollment": {
      const item = (await tx.enrollments(id, actor)).find((row) => row.id === secondId);
      if (!item) fail("LEAGUE_ENROLLMENT_NOT_FOUND");
      const currentLeague = item.feeCents === undefined ? await league() : undefined;
      return ok(await enrollmentBody(item, item.feeCents ?? currentLeague!.feeCents, item.currency ?? currentLeague!.currency));
    }
    case "matches": {
      const matches = [];
      for (const row of (await tx.matches(actor)).sort(compareId)) if (await visibleMatch(tx, actor, row)) matches.push(row);
      const { items, nextCursor } = paginate(matches, page);
      const responses = [];
      for (const row of items) responses.push(await matchResponse(tx, row));
      return ok({ items: responses, nextCursor });
    }
    case "match": return ok(await matchResponse(tx, await match()));
    case "propose":
    case "accept": {
      const row = await match();
      if (!["unscheduled", "scheduled"].includes(row.status)) fail("MATCH_STATE_CONFLICT");
      const pending = action.name === "accept" ? await tx.proposal(id, true) : null;
      if (action.name === "accept" && (!pending || pending.id !== action.input.proposalId || pending.proposedByUserId === actor)) {
        fail("MATCH_STATE_CONFLICT");
      }
      const proposal = action.name === "propose" ? action.input : pending!;
      if (new Date(proposal.startsAt) <= current || (row.windowStartsAt && new Date(proposal.startsAt) < row.windowStartsAt)
        || (row.windowEndsAt && new Date(proposal.endsAt) > row.windowEndsAt)) fail("MATCH_STATE_CONFLICT");
      const proposer = pending?.proposedByUserId ?? actor;
      if (proposal.bookingId && !await tx.bookingMatches(proposal.bookingId, proposer, proposal.startsAt, proposal.endsAt)) fail("MATCH_STATE_CONFLICT");
      if (action.name === "propose") await tx.propose(id, actor, action.input);
      else {
        await tx.acceptProposal(id, action.input.proposalId);
        row.status = "scheduled";
        row.scheduledStartsAt = new Date(proposal.startsAt);
        row.scheduledEndsAt = new Date(proposal.endsAt);
        row.courtBookingId = proposal.bookingId ?? null;
      }
      return ok(await matchResponse(tx, row));
    }
    case "score": {
      const row = await match();
      const winner = validScore(action.input.sets);
      if (!winner) fail("VALIDATION_ERROR");
      const history = await tx.reports(id);
      if (!["unscheduled", "scheduled", "awaiting_confirmation"].includes(row.status)
        || (row.windowStartsAt && row.windowStartsAt > current)
        || (row.scheduledEndsAt && row.scheduledEndsAt > current)
        || history.some((item) => item.reportedByUserId === actor) || history.length > 1) fail("MATCH_STATE_CONFLICT");
      const winnerId = winner === "a" ? row.playerAId : row.playerBId;
      const first = history[0];
      const agrees = !!first && first.confirmBy >= current
        && JSON.stringify(first.sets.map(({ playerAGames, playerBGames }) => [playerAGames, playerBGames]))
          === JSON.stringify(action.input.sets.map(({ playerAGames, playerBGames }) => [playerAGames, playerBGames]));
      await tx.reportScore(id, actor, winnerId, action.input.sets, !first ? "pending" : agrees ? "confirmed" : "disputed");
      row.status = !first ? "awaiting_confirmation" : agrees ? "confirmed" : "disputed";
      if (agrees) {
        row.winnerId = winnerId;
        row.confirmedAt = await tx.confirmationTime();
      }
      await tx.updateMatch(row);
      if (row.status === "disputed") await cancelDisputedRuns(tx, row);
      if (agrees) {
        await persistReplayedRatings(tx);
        for (const [index, playerId] of matchActors(row).entries()) {
          if (row.divisionId) await tx.addStanding(row.divisionId, playerId, action.input.sets, index === 0, winnerId === playerId);
          if (row.source === "gauntlet") {
            const run = (await tx.runs(playerId)).find((item) => item.currentMatchId === row.id && item.status === "in_progress");
            if (run) await tx.updateRun({ ...run, status: "completed", completedMatches: run.completedMatches + 1 });
          }
        }
      }
      return ok(await matchResponse(tx, row));
    }
    case "runs": {
      const rows = [];
      for (const run of (await tx.runs(actor)).sort(compareId)) {
        if (!run.currentMatchId || await visibleMatch(tx, actor, await tx.match(run.currentMatchId))) rows.push(publicRun(run));
      }
      return ok(paginate(rows, page));
    }
    case "run": return ok(publicRun(await ownedRun()));
    case "startRun": {
      if ((await tx.runs(actor)).some((run) => ["matching", "in_progress"].includes(run.status))) fail("GAUNTLET_RUN_ACTIVE");
      const player = await tx.player(actor);
      const run = await tx.startRun(actor, player && { city: player.city, state: player.state });
      if (player?.city && player.state) {
        const { get: getRating } = await ratings(tx);
        const ownRating = (await getRating(actor)).rating;
        const candidates = [];
        for (const item of await tx.runs()) {
          if (item.status !== "matching" || item.playerId === actor || await tx.blocked(actor, item.playerId)) continue;
          const other = await tx.player(item.playerId);
          if (!other?.adult || (other.city ?? item.city)?.toLowerCase() !== player.city.toLowerCase()
            || (other.state ?? item.state)?.toLowerCase() !== player.state.toLowerCase()) continue;
          candidates.push({ item, gap: Math.abs((await getRating(other.id)).rating - ownRating) });
        }
        const candidate = candidates.sort((a, b) => a.gap - b.gap || +a.item.createdAt - +b.item.createdAt || compareId(a.item, b.item))[0];
        if (candidate && !await tx.blocked(actor, candidate.item.playerId)) {
          const assigned = await tx.createMatch(actor, candidate.item.playerId);
          if (assigned) {
            Object.assign(run, { status: "in_progress", currentMatchId: assigned.id });
            await tx.updateRun(run);
            await tx.updateRun({ ...candidate.item, status: "in_progress", currentMatchId: assigned.id });
          }
        }
      }
      return ok(publicRun(run), 201, `/api/v1/gauntlet/runs/${run.id}`);
    }
    case "cancelRun": {
      const run = await ownedRun();
      if (run.status !== "matching" || run.currentMatchId) fail("GAUNTLET_RUN_STATE_CONFLICT");
      run.status = "cancelled";
      await tx.updateRun(run);
      return ok(publicRun(run));
    }
    case "history": return ok(await tx.ratingHistory(actor, page));
    case "blocks": return ok(paginate((await tx.blocks(actor)).map((item) => ({
      id: blockId(actor, item.blockedId), displayLabel: null, createdAt: item.createdAt,
    })).sort((a, b) => +b.createdAt - +a.createdAt || compareId(a, b)), page));
    case "block": {
      const known = await tx.blockContext(actor, action.input);
      if (known) return ok({ id: blockId(actor, known) });
      const resolved = await targetResolution(tx, actor, action.input, false);
      const affected = (await tx.matches(actor)).filter((row) => matchActors(row).includes(resolved.userId)
        && ["unscheduled", "scheduled", "awaiting_confirmation"].includes(row.status));
      for (const row of affected) {
        row.status = "disputed";
        await tx.updateMatch(row);
        await cancelDisputedRuns(tx, row);
      }
      await tx.addBlock(actor, resolved.userId, action.input);
      return ok({ id: blockId(actor, resolved.userId) });
    }
    case "unblock": {
      const item = (await tx.blocks(actor)).find((row) => blockId(actor, row.blockedId) === id);
      if (!item) fail("BLOCK_NOT_FOUND");
      await tx.removeBlock(actor, item.blockedId);
      return ok(null, 204);
    }
    case "report": {
      const { target, reason, details } = action.input;
      return ok({ id: await tx.safetyReport(actor, await targetResolution(tx, actor, target, true), reason, details) }, 201);
    }
  }
}

function publicRun({ id, status, currentMatchId, completedMatches, createdAt, updatedAt }: Run) {
  return { id, status, currentMatchId, completedMatches, createdAt, updatedAt };
}
