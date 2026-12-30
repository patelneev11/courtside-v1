import { randomUUID } from "node:crypto";
import {
  InMemoryClipUploads, InMemoryJobStore, MAX_UPLOAD_GRANT_TTL_MS, SANDBOX_UPLOAD_ORIGIN, type JobOutcome,
} from "@courtside/ai-coach";
import type { ClipVideoStorage } from "./clip-video-storage.js";

type Grant = { id: string; policyVersion: string; grantedAt: number; revokedAt?: number };
type Owned = { ownerId: string; grant: Grant; deletedAt?: number };
export type ClipRecord = Owned & { id: string; expiresAt: number };
export type JobRecord = Owned & { id: string; uploadId: string };
type Measurement = Parameters<InMemoryClipUploads["complete"]>[1];

export interface CoachLifecycleStore {
  current(ownerId: string): Grant | undefined;
  grant(ownerId: string, key: string): void;
  revoke(ownerId: string, media?: ClipVideoStorage): Promise<void>;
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
    private readonly isEligible: (id: string) => Promise<boolean>,
    private readonly isActive: (id: string) => boolean,
    private readonly durationFor: (id: string) => number | undefined,
  ) { super(records); }

  override async pendingOutbox() {
    const pending = await super.pendingOutbox();
    const active: string[] = [];
    for (const id of pending) {
      if (await this.isEligible(id) && this.isActive(id)) active.push(id);
      else await this.cancel(id);
    }
    return active;
  }

  async cancel(id: string) {
    await super.markPublished(id);
    const now = Date.now();
    const lease = randomUUID();
    const claim = await super.claim(id, lease, now, 1_000);
    if (claim.kind === "claimed") await super.finish(id, lease, withdrawn, now);
  }

  override async claim(id: string, owner: string, now: number, leaseMs: number) {
    if (!(await this.isEligible(id)) || !this.isActive(id)) {
      await this.cancel(id);
      return { kind: "done" as const };
    }
    return super.claim(id, owner, now, leaseMs);
  }

  override async startAttempt(id: string, owner: string, now: number) {
    return await this.isEligible(id) && this.isActive(id)
      ? super.startAttempt(id, owner, now) : "consent_withdrawn" as const;
  }

  override async finish(id: string, owner: string, outcome: JobOutcome, now: number) {
    if (!(await this.isEligible(id)) || !this.isActive(id)) return super.finish(id, owner, withdrawn, now);
    if (outcome.status === "succeeded") {
      const duration = this.durationFor(id);
      if (duration === undefined || (outcome.result.hud && outcome.result.hud.durationMs !== duration) || outcome.result.strokes.some((stroke) =>
        stroke.phases.some(({ atMs }) => atMs >= duration) ||
        stroke.swingPath.some(({ atMs, x, y }, i, points) =>
          atMs >= duration || (i > 0 && atMs <= points[i - 1].atMs) || x < 0 || x > 1 || y < 0 || y > 1),
      )) return super.finish(id, owner, { status: "failed", reason: "invalid_result" }, now);
    }
    return super.finish(id, owner, outcome, now);
  }

  override async release(id: string, owner: string, retryAt: number, now: number) {
    if (await this.isEligible(id) && this.isActive(id)) return super.release(id, owner, retryAt, now);
    return super.finish(id, owner, withdrawn, now).then(() => false);
  }
}

export class SandboxCoachStore implements CoachLifecycleStore {
  private readonly grants = new Map<string, Grant>();
  private readonly consumedGrantKeys = new Set<string>();
  private readonly clips = new Map<string, ClipRecord & { grantUrl: string }>();
  private readonly jobs = new Map<string, JobRecord>();
  private readonly uploadJobs = new Map<string, JobRecord>();
  private readonly clipDurations = new Map<string, number>();
  private readonly pendingMediaDeletion = new Set<string>();
  private readonly uploads = new InMemoryClipUploads(MAX_UPLOAD_GRANT_TTL_MS);
  readonly pipeline: FencedJobs;

  private eligible: (ownerId: string) => Promise<boolean> = async () => false;

  constructor(readonly policyVersion: string, private readonly uploadBaseUrl?: string) {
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
    }, async (id) => {
      const job = this.jobs.get(id);
      return !!job && await this.eligibleJob(job);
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
    return grant?.revokedAt === undefined && grant?.policyVersion === this.policyVersion ? grant : undefined;
  }

  grant(ownerId: string, key: string) {
    if (this.consumedGrantKeys.has(key)) return;
    this.consumedGrantKeys.add(key);
    if (this.current(ownerId)) return;
    const grant = { id: randomUUID(), policyVersion: this.policyVersion, grantedAt: Date.now() };
    this.grants.set(ownerId, grant);
  }

  async revoke(ownerId: string, media?: ClipVideoStorage) {
    const grant = this.grants.get(ownerId);
    const now = Date.now();
    if (grant && grant.revokedAt === undefined) grant.revokedAt = now;
    for (const clip of this.clips.values()) {
      if (clip.ownerId !== ownerId || clip.deletedAt !== undefined) continue;
      clip.deletedAt = now;
      this.clipDurations.delete(clip.id);
      if (media) this.pendingMediaDeletion.add(clip.id);
    }
    for (const job of this.jobs.values()) {
      if (job.ownerId === ownerId && job.deletedAt === undefined) job.deletedAt = now;
    }
    await this.pipeline.deleteUserData(ownerId, now);
    if (media) {
      await Promise.all([...this.pendingMediaDeletion].filter((id) => this.clips.get(id)?.ownerId === ownerId).map(async (id) => {
        await media.hardDelete(id);
        this.pendingMediaDeletion.delete(id);
      }));
    }
  }

  active(record: Owned) {
    return record.deletedAt === undefined && this.current(record.ownerId) === record.grant;
  }

  activeJob(job: JobRecord) {
    const clip = this.clips.get(job.uploadId);
    return this.active(job) && !!clip && this.active(clip);
  }

  setEligibilityCheck(check: (ownerId: string) => Promise<boolean>) {
    this.eligible = check;
  }

  async eligibleJob(job: JobRecord) {
    return this.activeJob(job) && await this.eligible(job.ownerId) && this.activeJob(job);
  }

  clip(id: string) { return this.clips.get(id); }
  job(id: string) { return this.jobs.get(id); }
  jobForUpload(id: string) { return this.uploadJobs.get(id); }
  addJob(id: string, clip: ClipRecord) {
    const job = { id, uploadId: clip.id, ownerId: clip.ownerId, grant: clip.grant };
    this.jobs.set(id, job);
    this.uploadJobs.set(clip.id, job);
  }
  async presign(ownerId: string, grant: Grant, input: Parameters<InMemoryClipUploads["presign"]>[1], now: number) {
    const issued = await this.uploads.presign(ownerId, input, now);
    this.clips.set(issued.uploadId, { id: issued.uploadId, ownerId, grant, expiresAt: issued.expiresAt, grantUrl: issued.url });
    return issued;
  }

  uploadUrl(issued: Awaited<ReturnType<InMemoryClipUploads["presign"]>>) {
    if (!this.uploadBaseUrl) return issued.url;
    return `${this.uploadBaseUrl}/${issued.uploadId}${new URL(issued.url).search}`;
  }

  upload(id: string) { return this.uploads.upload(id); }

  private canonicalGrantUrl(grantUrl: string) {
    const parsed = URL.parse(grantUrl);
    const id = parsed?.pathname.split("/").at(-1);
    const token = parsed?.searchParams.get("grant");
    const url = this.uploadBaseUrl && id && token && grantUrl.startsWith(`${this.uploadBaseUrl}/`)
      ? `${SANDBOX_UPLOAD_ORIGIN}/clips/${id}?grant=${encodeURIComponent(token)}`
      : grantUrl;
    return { url, clip: id ? this.clips.get(id) : undefined };
  }

  async hasPendingUpload(grantUrl: string, now = Date.now()) {
    const { url, clip } = this.canonicalGrantUrl(grantUrl);
    if (!clip || url !== clip.grantUrl || now >= clip.expiresAt || !this.active(clip)) return false;
    const upload = await this.uploads.upload(clip.id);
    return !!upload && "pending" in upload;
  }

  completeUpload(grantUrl: string, measured: Measurement, now = Date.now()) {
    const { url, clip } = this.canonicalGrantUrl(grantUrl);
    if (!clip || !this.active(clip) || !this.uploads.complete(url, measured, now)) return false;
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
}
