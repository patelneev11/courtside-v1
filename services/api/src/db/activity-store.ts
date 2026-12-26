export type ActivityLog = {
  id: string; ownerId: string; startsAt: string; endsAt: string;
  distanceMeters: number | null; caloriesBurned: number | null; createdAt: string;
};
export type Post = {
  id: string; authorId: string; text: string; visibility: "private" | "community"; createdAt: string;
};
export type Comment = { id: string; authorId: string; text: string; createdAt: string };
export type Scope = { city: string; state: string } | { clubId: string; courtName?: string };
export type VerifiedRating = { playerId: string; courtsideRating: number };
export type Reply = { status: number; body?: unknown; location?: string; expiresAt?: number };
export type Receipt = { fingerprint: string; response?: Reply; expiresAt: number };
type Stored<T> = T | Promise<T>;

export interface ActivityStore {
  hasActivityHealthConsent(userId: string): Stored<boolean>;
  blocked(a: string, b: string): Stored<boolean>;
  logs(ownerId: string): Stored<ActivityLog[]>;
  log(id: string, actorId: string): Stored<ActivityLog | undefined>;
  createLog(log: ActivityLog): Stored<ActivityLog>;
  posts(actorId: string): Stored<Post[]>;
  post(id: string, actorId: string): Stored<Post | undefined>;
  createPost(post: Post): Stored<Post>;
  deletePost(id: string, actorId: string): Stored<void>;
  kudos(postId: string, actorId: string): Stored<string[]>;
  setKudos(postId: string, authorId: string, present: boolean): Stored<void>;
  comments(postId: string, actorId: string): Stored<Comment[]>;
  createComment(postId: string, comment: Comment): Stored<Comment>;
  ranked(scope: Scope, actorId: string): Stored<VerifiedRating[] | undefined>;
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
  private readonly receipts = new Map<string, Receipt>();
  private readonly pendingReceipts = new Map<string, Receipt>();
  private nextSweep = 0;

  constructor(private readonly maxReceipts = 10_000) {}
  hasActivityHealthConsent(id: string) { return this.healthConsent.has(id); }
  setActivityHealthConsent(id: string, granted: boolean) {
    if (granted) this.healthConsent.add(id);
    else this.healthConsent.delete(id);
  }

  blocked(a: string, b: string) { return Boolean(this.blocks.get(a)?.has(b) || this.blocks.get(b)?.has(a)); }
  setBlock(from: string, to: string, blocked: boolean) {
    const targets = this.blocks.get(from) ?? new Set<string>();
    if (blocked) targets.add(to);
    else targets.delete(to);
    if (targets.size) this.blocks.set(from, targets);
    else this.blocks.delete(from);
  }

  logs(ownerId: string) { return [...this.sessions.values()].filter((log) => log.ownerId === ownerId); }
  log(id: string) { return this.sessions.get(id); }
  createLog(log: ActivityLog) { this.sessions.set(log.id, log); return log; }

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
