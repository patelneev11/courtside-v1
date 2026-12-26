import {
  InMemoryQueue, MockClipProvider, ProviderError, admissionTermsSchema, clipUploadRequestSchema, createClipJobInputSchema,
  runWorker, publishOutbox, providerResultSchema, queueMessageSchema, validateClipUploadGrant,
  type AdmissionTerms, type ClipAnalysisJob, type ClipProvider, type RejectionReason, type WorkerDeps,
} from "@courtside/ai-coach";
import type { Reply } from "./db/activity-store.js";
import { SandboxCoachStore, type ClipRecord, type JobRecord } from "./db/ai-coach-store.js";
import type { AccountRecord } from "./db/types.js";
import { created, noContent, ok, parse, requireAdult, route, screenedAdult, type Mutate } from "./phase-http.js";
import { consentInput, uuid } from "./schemas/activity.js";
import { ApiError } from "./schemas/auth.js";

export type CoachOptions = {
  policyVersion?: string;
  store?: SandboxCoachStore;
  termsFor?: (actor: AccountRecord) => AdmissionTerms | undefined;
  provider?: ClipProvider;
};
type ErrorCode = ConstructorParameters<typeof ApiError>[0];
const admissionErrors: Record<RejectionReason, ErrorCode> = {
  invalid_request: "VALIDATION_ERROR", invalid_terms: "AI_COACH_CAPACITY_UNAVAILABLE",
  age_unverified: "CONSENT_REQUIRED", parental_consent_required: "MINOR_AI_COACH_RESTRICTED",
  consent_required: "CONSENT_REQUIRED", upload_not_found: "CLIP_UPLOAD_NOT_FOUND",
  upload_incomplete: "CLIP_UPLOAD_INCOMPLETE", invalid_upload: "CLIP_INVALID", clip_too_large: "CLIP_INVALID",
  clip_too_long: "CLIP_INVALID", input_too_long: "CLIP_INVALID", idempotency_conflict: "IDEMPOTENCY_CONFLICT",
  quota_exhausted: "AI_COACH_QUOTA_EXHAUSTED", user_spend_cap: "AI_COACH_USER_SPEND_CAP",
  global_daily_cap: "AI_COACH_CAPACITY_UNAVAILABLE", global_monthly_cap: "AI_COACH_CAPACITY_UNAVAILABLE",
  ledger_overflow: "AI_COACH_CAPACITY_UNAVAILABLE",
};

export function secondsToNextUtcMonth(now: number) {
  const date = new Date(now);
  return Math.ceil((Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) - now) / 1000);
}

function hud(job: ClipAnalysisJob) {
  const frames = new Map<number, {
    offsetMs: number; points: { landmark: string; x: number; y: number }[];
    angles: { joint: string; degrees: number }[]; racketHeadSpeedMps: number | null;
  }>();
  const markers: { offsetMs: number; phase: "unit_turn" | "contact" | "follow_through" }[] = [];
  for (const stroke of job.result?.strokes ?? []) {
    for (const phase of stroke.phases) markers.push({ offsetMs: phase.atMs, phase: phase.name });
    for (const { atMs, x, y } of stroke.swingPath) {
      if (frames.has(atMs)) continue;
      const contact = stroke.phases.find((phase) => phase.name === "contact")?.atMs === atMs;
      frames.set(atMs, {
        offsetMs: atMs, points: [{ landmark: "racket_head", x, y }],
        angles: contact ? Object.entries(stroke.angles).map(([joint, degrees]) => ({ joint, degrees: Math.abs(degrees) })) : [],
        racketHeadSpeedMps: contact ? stroke.racketHeadSpeedKph / 3.6 : null,
      });
    }
  }
  return {
    durationMs: job.clip.durationMs,
    frames: [...frames.values()].sort((a, b) => a.offsetMs - b.offsetMs).slice(0, 3600),
    markers: markers.sort((a, b) => a.offsetMs - b.offsetMs).slice(0, 256),
  };
}

function ownedClip(store: SandboxCoachStore, ownerId: string, id: string, replay?: Reply) {
  const clip = store.clip(id);
  if (!clip || clip.ownerId !== ownerId || (clip.deletedAt !== undefined && !replay)) {
    throw new ApiError("CLIP_UPLOAD_NOT_FOUND");
  }
  return clip;
}
function ownedJob(store: SandboxCoachStore, ownerId: string, id: string, replay?: Reply) {
  const job = store.job(id);
  if (!job || job.ownerId !== ownerId || (job.deletedAt !== undefined && !replay)) {
    throw new ApiError("AI_COACH_JOB_NOT_FOUND");
  }
  return job;
}

function sandboxProvider(): ClipProvider {
  const provider = new MockClipProvider({
    usage: { inputTokens: 0, outputTokens: 0, modelCostMicroUsd: 0, videoCostMicroUsd: 0 },
  });
  return { mode: provider.mode, async analyze(input) {
    const response = await provider.analyze(input);
    if (input.clip.durationMs > 1100) return response;
    const result = providerResultSchema.parse(JSON.parse(response.result));
    const last = input.clip.durationMs - 1;
    const offsets = [0, Math.floor(last / 2), last];
    for (const stroke of result.strokes) {
      stroke.phases.forEach((phase, i) => { phase.atMs = offsets[i]; });
      stroke.swingPath.forEach((point, i) => { point.atMs = offsets[i]; });
    }
    return { ...response, result: JSON.stringify(result) };
  } };
}

export function coachRoutes(
  getAccount: (id: string) => Promise<AccountRecord | null>, mutate: Mutate,
  limitWithdrawal: (actor: string) => number, options: CoachOptions = {},
) {
  const store = options.store ?? new SandboxCoachStore(options.policyVersion ?? "v1");
  store.setEligibilityCheck(async (id) => {
    const account = await getAccount(id);
    return !!account && screenedAdult(account);
  });
  const provider = options.provider ?? sandboxProvider();
  const queue = new class extends InMemoryQueue {
    override async send(body: string) {
      const { jobId } = queueMessageSchema.parse(JSON.parse(body));
      const job = store.job(jobId);
      if (job && await store.eligibleJob(job) && store.activeJob(job)) await super.send(body);
    }
  }({ maxReceiveCount: 5, visibilityTimeoutSeconds: 1 });
  const worker: WorkerDeps = {
    workerId: "api-sandbox", store: store.pipeline, queue, retryBackoffMs: 1_000, onEvent: () => {},
    provider: { mode: provider.mode, async analyze(input) {
      const job = store.jobForUpload(input.clip.uploadId);
      if (!job || !(await store.eligibleJob(job)) || !store.activeJob(job)) throw new ProviderError("consent_withdrawn", false);
      return provider.analyze(input);
    } },
  };
  const controller = new AbortController();
  let activeWorker = false;
  let publishing = Promise.resolve();
  function dispatch() {
    publishing = publishing.then(async () => {
      await publishOutbox(store.pipeline, queue);
      if (activeWorker || controller.signal.aborted || !queue.size) return;
      activeWorker = true;
      void runWorker(worker, { signal: controller.signal, idleMs: 100 }).catch(() => {}).finally(() => {
        activeWorker = false;
      });
    }).catch(() => {});
  }

  function requireConsent(actor: AccountRecord) {
    requireAdult(actor, "MINOR_AI_COACH_RESTRICTED");
    const grant = store.current(actor.id);
    if (!grant) throw new ApiError("CONSENT_REQUIRED");
    return grant;
  }
  function termsFor(actor: AccountRecord) {
    requireAdult(actor, "MINOR_AI_COACH_RESTRICTED");
    const terms = options.termsFor?.(actor);
    if (!terms) throw new ApiError("ENTITLEMENT_REQUIRED");
    const parsed = admissionTermsSchema.safeParse(terms);
    if (!parsed.success) throw new ApiError("AI_COACH_CAPACITY_UNAVAILABLE");
    return parsed.data;
  }

  const readable = async (job: JobRecord) => {
    const result = await store.pipeline.getForUser(job.id, job.ownerId);
    if (!result || job.deletedAt !== undefined) throw new ApiError("AI_COACH_JOB_NOT_FOUND");
    return result;
  };

  return {
    stop: () => controller.abort(),
    routes: [
      route("PUT", "/ai-coach/consent", async (ctx) => {
        const input = parse(consentInput, await ctx.readJson());
        return mutate(ctx, input, (scope) => {
          store.grant(ctx.actor.id, scope);
          return noContent;
        }, { limited: true, authorize: () => {
          requireAdult(ctx.actor, "MINOR_AI_COACH_RESTRICTED");
          if (input.policyVersion !== store.policyVersion) throw new ApiError("CONSENT_VERSION_MISMATCH");
        } });
      }),
      route("DELETE", "/ai-coach/consent", (ctx) => mutate(ctx, null, () => {
        store.revoke(ctx.actor.id);
        return noContent;
      }, { limited: true, rateLimit: limitWithdrawal })),
      route("POST", "/ai-coach/clips/uploads", async (ctx) => {
        const input = parse(clipUploadRequestSchema, await ctx.readJson());
        const terms = termsFor(ctx.actor);
        const grant = requireConsent(ctx.actor);
        return mutate(ctx, input, async () => {
          if (input.sizeBytes > terms.limits.maxClipBytes) throw new ApiError("VALIDATION_ERROR");
          const now = Date.now();
          const issued = await store.presign(ctx.actor.id, grant, input, now).catch(() => {
            throw new ApiError("CLIP_UPLOAD_UNAVAILABLE");
          });
          if (!store.active(store.clip(issued.uploadId)!)) throw new ApiError("CONSENT_REQUIRED");
          const validated = validateClipUploadGrant(issued, input, now, Date.now());
          if (!validated) throw new ApiError("CLIP_UPLOAD_UNAVAILABLE");
          return {
            ...created({
              id: issued.uploadId, uploadUrl: issued.url, contentType: input.contentType,
              expiresAt: new Date(issued.expiresAt).toISOString(),
            }), expiresAt: issued.expiresAt,
          };
        }, { limited: true, authorize: (replay) => {
          if (!replay) return;
          const clip = ownedClip(store, ctx.actor.id, (replay.body as { id: string }).id);
          if (!store.active(clip)) throw new ApiError("CONSENT_REQUIRED");
        } });
      }),
      route("DELETE", "/ai-coach/clips/:id", (ctx, id) => {
        const uploadId = parse(uuid, id).toLowerCase();
        return mutate(ctx, null, () => {
          store.deleteClip(uploadId);
          return noContent;
        }, { authorize: (replay) => { ownedClip(store, ctx.actor.id, uploadId, replay); } });
      }),
      route("POST", "/ai-coach/jobs", async (ctx) => {
        const { uploadId: rawId } = parse(createClipJobInputSchema, await ctx.readJson());
        const uploadId = rawId.toLowerCase();
        const terms = termsFor(ctx.actor);
        requireConsent(ctx.actor);
        let clip: ClipRecord;
        return mutate(ctx, { uploadId }, async () => {
          const media = await store.upload(uploadId);
          if (!store.active(clip)) throw new ApiError("CONSENT_REQUIRED");
          if (!media || ("pending" in media && clip.expiresAt <= Date.now())) throw new ApiError("CLIP_UPLOAD_EXPIRED");
          if (!("pending" in media) && media.durationMs < 3) throw new ApiError("CLIP_INVALID");
          const now = Date.now();
          const result = await store.pipeline.admit(ctx.actor.id, {
            uploadId, idempotencyKey: uploadId, statedInjuries: [],
          }, terms, now);
          if (!result.ok) {
            if (result.reason === "quota_exhausted" || result.reason === "user_spend_cap") {
              ctx.response.setHeader("Retry-After", secondsToNextUtcMonth(now));
            }
            throw new ApiError(admissionErrors[result.reason]);
          }
          const jobId = result.job.id;
          if (result.duplicate) {
            const prior = store.job(jobId);
            if (!prior || prior.deletedAt !== undefined) throw new ApiError("CLIP_UPLOAD_CONSUMED");
            if (!store.activeJob(prior)) throw new ApiError("CONSENT_REQUIRED");
            return { status: 202, body: { jobId }, location: `/api/v1/ai-coach/jobs/${jobId}` };
          }
          store.addJob(jobId, clip);
          if (!store.active(clip)) {
            await store.pipeline.cancel(jobId);
            throw new ApiError("CONSENT_REQUIRED");
          }
          dispatch();
          return { status: 202, body: { jobId }, location: `/api/v1/ai-coach/jobs/${jobId}` };
        }, { limited: true, authorize: (replay) => {
          clip = ownedClip(store, ctx.actor.id, uploadId);
          if (!store.active(clip)) throw new ApiError("CONSENT_REQUIRED");
          if (replay) ownedJob(store, ctx.actor.id, (replay.body as { jobId: string }).jobId);
        } });
      }),
      route("GET", "/ai-coach/jobs/:id", async ({ actor }, id) => {
        const row = ownedJob(store, actor.id, parse(uuid, id).toLowerCase());
        requireAdult(actor, "MINOR_AI_COACH_RESTRICTED");
        const job = await readable(row);
        const withdrawn = row.grant.revokedAt !== undefined &&
          (job.finishedAt === undefined || job.failureReason === "consent_withdrawn");
        return ok({
          id: job.id, uploadId: job.clip.uploadId,
          status: withdrawn ? "failed" : job.status,
          admittedAt: new Date(job.admittedAt).toISOString(), deadlineAt: new Date(job.deadlineAt).toISOString(),
          finishedAt: withdrawn ? new Date(row.grant.revokedAt!).toISOString() :
            job.finishedAt === undefined ? null : new Date(job.finishedAt).toISOString(),
          failureCode: withdrawn || job.failureReason === "consent_withdrawn" ? "CONSENT_REVOKED" :
            job.status === "failed" ? "ANALYSIS_FAILED" : job.status === "expired" ? "DEADLINE_EXCEEDED" : null,
        });
      }),
      route("DELETE", "/ai-coach/jobs/:id", (ctx, id) => {
        const jobId = parse(uuid, id).toLowerCase();
        return mutate(ctx, null, () => {
          store.deleteJob(jobId);
          return noContent;
        }, { authorize: (replay) => { ownedJob(store, ctx.actor.id, jobId, replay); } });
      }),
      route("GET", "/ai-coach/jobs/:id/feedback", async ({ actor }, id) => {
        const row = ownedJob(store, actor.id, parse(uuid, id).toLowerCase());
        requireConsent(actor);
        const job = await readable(row);
        if (!store.activeJob(row)) throw new ApiError("CONSENT_REQUIRED");
        if (job.status !== "succeeded" || !job.result) throw new ApiError("AI_COACH_FEEDBACK_UNAVAILABLE");
        return ok({
          jobId: job.id, summary: job.result.feedback[0], recommendations: job.result.feedback.slice(0, 8),
          ...store.playbackFor(row), hud: hud(job),
        });
      }),
    ],
  };
}
