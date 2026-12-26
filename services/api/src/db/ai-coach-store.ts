import { randomUUID } from "node:crypto";
import { InMemoryClipUploads, InMemoryJobStore, MAX_UPLOAD_GRANT_TTL_MS, type JobOutcome } from "@courtside/ai-coach";
import type { ActivityStore } from "./activity-store.js";

type Grant = { id: string; policyVersion: string; grantedAt: number; revokedAt?: number };
type Owned = { ownerId: string; grant: Grant; deletedAt?: number };
export type ClipRecord = Owned & { id: string; expiresAt: number };
export type JobRecord = Owned & { id: string; uploadId: string };
type Playback = { job: JobRecord; expiresAt: number };
type Measurement = Parameters<InMemoryClipUploads["complete"]>[1];

export interface CoachLifecycleStore {
  current(ownerId: string): Grant | undefined;
  grant(ownerId: string): Grant;
  revoke(ownerId: string): void;
  clip(id: string): ClipRecord | undefined;
  job(id: string): JobRecord | undefined;
  addJob(id: string, clip: ClipRecord): void;
  deleteClip(id: string): void;
  deleteJob(id: string): void;
}

const withdrawn = { status: "failed", reason: "consent_withdrawn" } as const;

class FencedJobs extends InMemoryJobStore {
  constructor(
    records: ConstructorParameters<typeof InMemoryJobStore>[0],
    private readonly isActive: (id: string) => boolean,
    private readonly durationFor: (id: string) => number | undefined,
  ) { super(records); }

  override async pendingOutbox() {
    const pending = await super.pendingOutbox();
    for (const id of pending) if (!this.isActive(id)) await this.cancel(id);
    return pending.filter(this.isActive);
  }

  async cancel(id: string) {
    await super.markPublished(id);
    const now = Date.now();
    const lease = randomUUID();
    const claim = await super.claim(id, lease, now, 1_000);
    if (claim.kind === "claimed") await super.finish(id, lease, withdrawn, now);
  }

  override async claim(id: string, owner: string, now: number, leaseMs: number) {
    if (!this.isActive(id)) {
      await this.cancel(id);
      return { kind: "done" as const };
    }
    return super.claim(id, owner, now, leaseMs);
  }

  override startAttempt(id: string, owner: string, now: number) {
    return this.isActive(id) ? super.startAttempt(id, owner, now) : Promise.resolve("consent_withdrawn" as const);
  }

  override finish(id: string, owner: string, outcome: JobOutcome, now: number) {
    if (!this.isActive(id)) return super.finish(id, owner, withdrawn, now);
    if (outcome.status === "succeeded") {
      const duration = this.durationFor(id);
      if (duration === undefined || outcome.result.strokes.some((stroke) =>
        stroke.phases.some(({ atMs }) => atMs >= duration) ||
        stroke.swingPath.some(({ atMs, x, y }, i, points) =>
          atMs >= duration || (i > 0 && atMs <= points[i - 1].atMs) || x < 0 || x > 1 || y < 0 || y > 1),
      )) return super.finish(id, owner, { status: "failed", reason: "invalid_result" }, now);
    }
    return super.finish(id, owner, outcome, now);
  }

  override release(id: string, owner: string, retryAt: number, now: number) {
    if (this.isActive(id)) return super.release(id, owner, retryAt, now);
    return super.finish(id, owner, withdrawn, now).then(() => false);
  }
}

export class SandboxCoachStore implements CoachLifecycleStore {
  private readonly grants = new Map<string, Grant>();
  private readonly clips = new Map<string, ClipRecord>();
  private readonly jobs = new Map<string, JobRecord>();
  private readonly uploadJobs = new Map<string, JobRecord>();
  private readonly clipDurations = new Map<string, number>();
  private readonly playback = new Map<string, Playback>();
  private readonly uploads = new InMemoryClipUploads(MAX_UPLOAD_GRANT_TTL_MS);
  readonly pipeline: FencedJobs;

  constructor(private readonly activity: ActivityStore, readonly policyVersion: string) {
    this.pipeline = new FencedJobs({
      subject: (ownerId) => {
        const grant = this.current(ownerId);
        return grant ? {
          ageYears: 18, verifiedParentalConsent: false,
          consent: { version: grant.id, video: true, healthData: true },
        } : undefined;
      },
      upload: async (id) => {
        const clip = this.clips.get(id);
        return clip && this.active(clip) ? this.uploads.upload(id) : undefined;
      },
    }, (id) => {
      const job = this.jobs.get(id);
      return !!job && this.activeJob(job);
    }, (id) => {
      const job = this.jobs.get(id);
      return job && this.clipDurations.get(job.uploadId);
    });
  }

  current(ownerId: string) {
    const grant = this.grants.get(ownerId);
    return this.activity.screening(ownerId) === "adult" && grant?.revokedAt === undefined &&
      grant?.policyVersion === this.policyVersion ? grant : undefined;
  }

  grant(ownerId: string) {
    const current = this.current(ownerId);
    if (current) return current;
    const grant = { id: randomUUID(), policyVersion: this.policyVersion, grantedAt: Date.now() };
    this.grants.set(ownerId, grant);
    return grant;
  }

  revoke(ownerId: string) {
    const grant = this.grants.get(ownerId);
    if (!grant || grant.revokedAt !== undefined) return;
    grant.revokedAt = Date.now();
    for (const job of this.jobs.values()) if (job.grant === grant) void this.pipeline.cancel(job.id);
  }

  active(record: Owned) {
    return record.deletedAt === undefined && this.current(record.ownerId) === record.grant;
  }

  activeJob(job: JobRecord) {
    const clip = this.clips.get(job.uploadId);
    return this.active(job) && !!clip && this.active(clip);
  }

  clip(id: string) { return this.clips.get(id); }
  job(id: string) { return this.jobs.get(id); }
  addJob(id: string, clip: ClipRecord) {
    const job = { id, uploadId: clip.id, ownerId: clip.ownerId, grant: clip.grant };
    this.jobs.set(id, job);
    this.uploadJobs.set(clip.id, job);
  }

  canAnalyze(uploadId: string) {
    const job = this.uploadJobs.get(uploadId);
    return !!job && this.activeJob(job);
  }

  async presign(ownerId: string, grant: Grant, input: Parameters<InMemoryClipUploads["presign"]>[1], now: number) {
    const issued = await this.uploads.presign(ownerId, input, now);
    this.clips.set(issued.uploadId, { id: issued.uploadId, ownerId, grant, expiresAt: issued.expiresAt });
    return issued;
  }

  upload(id: string) { return this.uploads.upload(id); }

  completeUpload(grantUrl: string, measured: Measurement, now = Date.now()) {
    const id = URL.parse(grantUrl)?.pathname.split("/").at(-1);
    const clip = id && this.clips.get(id);
    if (!clip || !this.active(clip) || !this.uploads.complete(grantUrl, measured, now)) return false;
    this.clipDurations.set(clip.id, measured.durationMs);
    return true;
  }

  deleteClip(id: string) {
    const clip = this.clips.get(id);
    if (!clip || clip.deletedAt !== undefined) return;
    clip.deletedAt = Date.now();
    this.clipDurations.delete(id);
    for (const job of this.jobs.values()) if (job.uploadId === id) this.deleteJob(job.id);
  }

  deleteJob(id: string) {
    const job = this.jobs.get(id);
    if (!job || job.deletedAt !== undefined) return;
    job.deletedAt = Date.now();
    void this.pipeline.cancel(id);
  }

  playbackFor(job: JobRecord) {
    const now = Date.now();
    for (const [url, grant] of this.playback) if (grant.expiresAt <= now) this.playback.delete(url);
    const url = `https://sandbox-playback.invalid/clips/${job.uploadId}?grant=${randomUUID()}`;
    const expiresAt = now + MAX_UPLOAD_GRANT_TTL_MS;
    this.playback.set(url, { job, expiresAt });
    return { playbackUrl: url, playbackExpiresAt: new Date(expiresAt).toISOString() };
  }

  canPlay(url: string, now = Date.now()) {
    const playback = this.playback.get(url);
    return !!playback && playback.expiresAt > now && this.activeJob(playback.job);
  }
}
