import type { ChallengeType, ScoreWindow, ScoringEvent } from "../scoring.js";
import { ApiError } from "../schemas/auth.js";
import type { BookStore } from "./book-store.js";

export type ActivityLog = {
  id: string; ownerId: string; startsAt: string; endsAt: string;
  distanceMeters: number | null; caloriesBurned: number | null; createdAt: string;
};
export type Post = {
  id: string; authorId: string; text: string; visibility: "private" | "community"; createdAt: string;
};
export type Comment = { id: string; authorId: string; text: string; createdAt: string };
export type Scope = { city: string; state: string } | { clubId: string; courtName?: string };
export type ScoringVenue = { clubId: string; courtId: string | null };
export type VerifiedRating = { playerId: string; courtsideRating: number };
export type Reply = { status: number; body?: unknown; location?: string; expiresAt?: number };
export type Receipt = { fingerprint: string; response?: Reply; expiresAt: number };
type Stored<T> = T | Promise<T>;

export interface ActivityStore {
  hasActivityHealthConsent(userId: string): Stored<boolean>;
  blocked(a: string, b: string): Stored<boolean>;
  logs(ownerId: string): Stored<ActivityLog[]>;
  log(id: string, actorId: string): Stored<ActivityLog | undefined>;
  createLog(log: ActivityLog, bookingId?: string): Stored<ActivityLog>;
  posts(actorId: string): Stored<Post[]>;
  post(id: string, actorId: string): Stored<Post | undefined>;
  createPost(post: Post): Stored<Post>;
  deletePost(id: string, actorId: string): Stored<void>;
  kudos(postId: string, actorId: string): Stored<string[]>;
  setKudos(postId: string, authorId: string, present: boolean): Stored<void>;
  comments(postId: string, actorId: string): Stored<Comment[]>;
  createComment(postId: string, comment: Comment): Stored<Comment>;
  ranked(scope: Scope, actorId: string): Stored<VerifiedRating[] | undefined>;
  scoringVenues(scope: Scope, actorId: string): Stored<ScoringVenue[]>;
  scoringEvents(window: ScoreWindow, type: ChallengeType, venues: ScoringVenue[] | undefined, playerIds: string[], viewerId: string): Stored<ScoringEvent[]>;
  scoringNames?(playerIds: string[]): Stored<Map<string, string | null>>;
  visible(userId: string): Stored<boolean>;
  setVisible(userId: string, visible: boolean): Stored<void>;
}

export interface PhaseReceipts {
  atomic?<T>(ownerId: string, operation: string, scope: string, work: () => Promise<T>): Promise<T>;
  receipt(key: string, now: number): Stored<Receipt | undefined>;
  saveReceipt(key: string, receipt: Receipt): Stored<void>;
  clearReceipt(key: string): Stored<void>;
}

export class MemoryActivityStore implements ActivityStore {
  private readonly healthConsent = new Set<string>();
  private readonly blocks = new Map<string, Set<string>>();
  private readonly sessions = new Map<string, ActivityLog>();
  private readonly feed = new Map<string, Post>();
  private readonly reactions = new Map<string, Set<string>>();
  private readonly threads = new Map<string, Comment[]>();
  private readonly rankings = new Map<string, VerifiedRating[]>();
  private readonly optedIn = new Set<string>();
  private readonly sessionBookings = new Map<string, string>();
  private scoringSources?: {
    book?: BookStore;
    matches?: () => ScoringMatch[];
    blocked?: (a: string, b: string) => boolean;
  };
  private readonly receipts = new Map<string, Receipt>();
  private readonly pendingReceipts = new Map<string, Receipt>();
  private nextSweep = 0;

  constructor(private readonly maxReceipts = 10_000) {}
  hasActivityHealthConsent(id: string) { return this.healthConsent.has(id); }
  setActivityHealthConsent(id: string, granted: boolean) {
    if (granted) this.healthConsent.add(id);
    else this.healthConsent.delete(id);
  }

  blocked(a: string, b: string) {
    return Boolean(this.blocks.get(a)?.has(b) || this.blocks.get(b)?.has(a) || this.scoringSources?.blocked?.(a, b));
  }
  setBlock(from: string, to: string, blocked: boolean) {
    const targets = this.blocks.get(from) ?? new Set<string>();
    if (blocked) targets.add(to);
    else targets.delete(to);
    if (targets.size) this.blocks.set(from, targets);
    else this.blocks.delete(from);
  }

  logs(ownerId: string) { return [...this.sessions.values()].filter((log) => log.ownerId === ownerId); }
  log(id: string) { return this.sessions.get(id); }
  async createLog(log: ActivityLog, bookingId?: string) {
    if (bookingId) {
      const booking = (await this.scoringSources?.book?.getOwned(log.ownerId, bookingId))?.booking;
      if (booking?.status !== "confirmed" || booking.item.kind !== "court"
        || Date.parse(booking.startsAt) > Date.parse(log.startsAt) || Date.parse(booking.endsAt) < Date.parse(log.endsAt)) {
        throw new ApiError("BOOKING_NOT_FOUND");
      }
    }
    if (this.logs(log.ownerId).some((prior) => {
      const priorBooking = this.sessionBookings.get(prior.id);
      return (bookingId && priorBooking === bookingId) || ((!bookingId || priorBooking)
        && Date.parse(prior.startsAt) < Date.parse(log.endsAt) && Date.parse(prior.endsAt) > Date.parse(log.startsAt));
    })) {
      throw new ApiError("SESSION_CONFLICT");
    }
    this.sessions.set(log.id, log);
    if (bookingId) this.sessionBookings.set(log.id, bookingId);
    return log;
  }

  posts() { return [...this.feed.values()]; }
  post(id: string) { return this.feed.get(id); }
  createPost(post: Post) { this.feed.set(post.id, post); return post; }
  deletePost(id: string) {
    this.feed.delete(id);
    this.reactions.delete(id);
    this.threads.delete(id);
  }

  kudos(id: string) { return [...(this.reactions.get(id) ?? [])]; }
  setKudos(id: string, authorId: string, present: boolean) {
    const authors = this.reactions.get(id) ?? new Set<string>();
    if (present) authors.add(authorId);
    else authors.delete(authorId);
    if (authors.size) this.reactions.set(id, authors);
    else this.reactions.delete(id);
  }

  comments(id: string) { return this.threads.get(id) ?? []; }
  createComment(id: string, comment: Comment) {
    const thread = this.comments(id);
    thread.push(comment);
    this.threads.set(id, thread);
    return comment;
  }

  ranked(scope: Scope) { return this.rankings.get(JSON.stringify(scope)); }
  setVerifiedRatings(scope: Scope, entries: VerifiedRating[]) {
    this.rankings.set(JSON.stringify(scope), structuredClone(entries));
  }

  useScoringSources(sources: NonNullable<MemoryActivityStore["scoringSources"]>) {
    this.scoringSources = sources;
  }

  async scoringVenues(scope: Scope, actor: string): Promise<ScoringVenue[]> {
    const clubs = await this.scoringSources?.book?.listClubs(actor) ?? [];
    return clubs.flatMap<ScoringVenue>(({ club, courtNames, courtIds }) => {
      if ("city" in scope) return club.city === scope.city && club.state === scope.state ? [{ clubId: club.id, courtId: null }] : [];
      if (club.id !== scope.clubId) return [];
      return scope.courtName ? Object.keys(courtNames).filter((slot) => courtNames[slot] === scope.courtName && courtIds[slot])
        .map((slot) => ({ clubId: club.id, courtId: courtIds[slot] })) : [{ clubId: club.id, courtId: null }];
    });
  }

  async scoringEvents(window: ScoreWindow, type: ChallengeType, venues: ScoringVenue[] | undefined, playerIds: string[], viewerId: string): Promise<ScoringEvent[]> {
    if (venues?.length === 0 || !playerIds.length) return [];
    const players = new Set(playerIds.filter((id) => this.visible(id) && !this.blocked(viewerId, id)));
    const events: ScoringEvent[] = [];
    const scoped = async (bookingId: string | undefined | null, owners: string[]) => {
      if (!venues) return true;
      const book = this.scoringSources?.book;
      if (!book || !bookingId) return false;
      for (const owner of owners) {
        const booking = (await book.getOwned(owner, bookingId))?.booking;
        if (booking?.status !== "confirmed" || booking.item.kind !== "court") continue;
        const { clubId, slotRef } = booking.item;
        const club = await book.getClub(clubId, owner);
        return venues.some((v) => v.clubId === clubId && (v.courtId === null || v.courtId === club?.courtIds[slotRef]));
      }
      return false;
    };
    if (type !== "verified_wins") {
      for (const log of this.sessions.values()) {
        if (!players.has(log.ownerId)) continue;
        const startsAt = new Date(log.startsAt), at = new Date(log.endsAt);
        const bookingId = this.sessionBookings.get(log.id);
        if (bookingId && at >= window.start && at < window.end && await scoped(bookingId, [log.ownerId])) {
          events.push({ id: log.id, playerId: log.ownerId, kind: "session", startsAt, at,
            qualifiedAt: new Date(Math.max(+at, Date.parse(log.createdAt))), verified: false,
            link: `booking:${bookingId}` });
        }
      }
      return events;
    }
    for (const match of this.scoringSources?.matches?.() ?? []) {
      const { confirmedAt: qualifiedAt, winnerId, playerAId, playerBId } = match;
      const at = match.scheduledEndsAt ?? qualifiedAt;
      if (match.status !== "confirmed" || !qualifiedAt || !at || at < window.start || at >= window.end || !winnerId) continue;
      const winners = [...new Set([winnerId, winnerId === playerAId ? match.partnerAId : match.partnerBId])]
        .filter((id): id is string => !!id && players.has(id));
      if (winners.length && await scoped(match.courtBookingId, [playerAId, playerBId, match.partnerAId, match.partnerBId]
        .filter((id): id is string => !!id))) {
        for (const playerId of winners) events.push({ id: match.id, kind: "match", playerId, at, qualifiedAt });
      }
    }
    return events;
  }

  visible(id: string) { return this.optedIn.has(id); }
  setVisible(id: string, visible: boolean) {
    if (visible) this.optedIn.add(id);
    else this.optedIn.delete(id);
  }

  receipt(key: string, now: number) {
    const pending = this.pendingReceipts.get(key);
    if (pending) return pending;
    if (now >= this.nextSweep) this.pruneReceipts(now);
    const receipt = this.receipts.get(key);
    if (receipt && receipt.expiresAt <= now) {
      this.receipts.delete(key);
      return undefined;
    }
    return receipt;
  }

  private pruneReceipts(now: number) {
    for (const [key, receipt] of this.receipts) {
      if (receipt.expiresAt <= now) this.receipts.delete(key);
    }
    this.nextSweep = now + 60_000;
  }

  saveReceipt(key: string, receipt: Receipt) {
    if (!receipt.response) {
      this.pendingReceipts.set(key, receipt);
      return;
    }
    this.pendingReceipts.delete(key);
    this.receipts.set(key, receipt);
    if (this.receipts.size > this.maxReceipts) {
      const oldest = this.receipts.keys().next();
      if (!oldest.done) this.receipts.delete(oldest.value);
    }
  }
  clearReceipt(key: string) { this.pendingReceipts.delete(key); }
}

type ScoringMatch = {
  id: string; status: string; playerAId: string | null; playerBId: string | null; partnerAId?: string | null; partnerBId?: string | null;
  scheduledEndsAt: Date | null;
  confirmedAt: Date | null; winnerId: string | null; courtBookingId: string | null;
};
