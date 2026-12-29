import { admissionTermsSchema, clipUploadRequestSchema, createClipJobInputSchema } from "@courtside/ai-coach";
import { z } from "zod";
import { admissionErrors, secondsToNextUtcMonth, type CoachOptions } from "./ai-coach-routes.js";
import type { IssueClipPlayback } from "./clip-playback.js";
import type { ClipVideoStorage } from "./db/clip-video-storage.js";
import type { PostgresCoachRunner } from "./db/postgres-coach-runner.js";
import type { PostgresCoachStore } from "./db/postgres-coach-store.js";
import type { AccountRecord } from "./db/types.js";
import { created, noContent, ok, parse, requireAdult, route, type Mutate } from "./phase-http.js";
import { consentInput, uuid } from "./schemas/activity.js";
import { ApiError } from "./schemas/auth.js";

const offsetMs = z.number().int().nonnegative();
const unitCoordinate = z.number().min(0).max(1);
const storedFeedback = z.object({
  summary: z.string().min(1).max(2000),
  recommendations: z.array(z.string().min(1).max(400)).max(8),
  hud: z.object({
    durationMs: z.number().int().positive(),
    frames: z.array(z.object({
      offsetMs,
      points: z.array(z.object({ landmark: z.string().min(1), x: unitCoordinate, y: unitCoordinate })).max(64),
      angles: z.array(z.object({ joint: z.string().min(1), degrees: z.number().min(0).max(360) })).max(32),
      racketHeadSpeedMps: z.number().nonnegative().nullable(),
    })).max(3600),
    markers: z.array(z.object({ offsetMs, phase: z.enum(["unit_turn", "contact", "follow_through"]) })).max(256),
  }).refine(({ durationMs, frames, markers }) =>
    frames.every((frame, i) => frame.offsetMs < durationMs && (!i || frames[i - 1].offsetMs < frame.offsetMs)) &&
    markers.every((marker) => marker.offsetMs < durationMs)),
});

export function postgresCoachRoutes(store: PostgresCoachStore, mutate: Mutate, limitWithdrawal: (actor: string) => number,
  issuePlayback: IssueClipPlayback, termsFor: CoachOptions["termsFor"],
  runner?: Pick<PostgresCoachRunner, "dispatch" | "schedulePurge">, clipVideo?: ClipVideoStorage) {
  function terms(actor: AccountRecord) {
    requireAdult(actor, "MINOR_AI_COACH_RESTRICTED");
    const configured = termsFor?.(actor);
    if (!configured) throw new ApiError("ENTITLEMENT_REQUIRED");
    const parsed = admissionTermsSchema.safeParse(configured);
    if (!parsed.success) throw new ApiError("AI_COACH_CAPACITY_UNAVAILABLE");
    return parsed.data;
  }

  return [
    route("PUT", "/ai-coach/consent", async (ctx) => {
      const input = parse(consentInput, await ctx.readJson());
      return mutate(ctx, input, async (scope) => {
        await store.lock(ctx.actor.id);
        await store.grant(ctx.actor.id, scope);
        return noContent;
      }, { limited: true, authorize: () => {
        requireAdult(ctx.actor, "MINOR_AI_COACH_RESTRICTED");
        if (input.policyVersion !== store.policyVersion) throw new ApiError("CONSENT_VERSION_MISMATCH");
      } });
    }),
    route("DELETE", "/ai-coach/consent", async (ctx) => {
      const result = await mutate(ctx, null, async () => {
        await store.lock(ctx.actor.id);
        await store.revoke(ctx.actor.id);
        return noContent;
      }, { limited: true, rateLimit: limitWithdrawal });
      runner?.schedulePurge();
      return result;
    }),
    route("POST", "/ai-coach/clips/uploads", async (ctx) => {
      const input = parse(clipUploadRequestSchema, await ctx.readJson());
      const { limits } = terms(ctx.actor);
      return mutate(ctx, input, async () => {
        if (input.sizeBytes > limits.maxClipBytes) throw new ApiError("VALIDATION_ERROR");
        const clip = await store.upload(ctx.actor.id, await store.requireConsent(ctx.actor.id), input);
        return { ...created(clip), expiresAt: Date.parse(clip.expiresAt) };
      }, { limited: true, authorize: async (replay) => {
        await store.lock(ctx.actor.id);
        const grant = await store.requireConsent(ctx.actor.id);
        if (replay) await store.ownedClip(ctx.actor.id, (replay.body as { id: string }).id, grant);
      } });
    }),
    route("POST", "/ai-coach/jobs", async (ctx) => {
      const uploadId = parse(createClipJobInputSchema, await ctx.readJson()).uploadId.toLowerCase();
      const admission = terms(ctx.actor);
      const { limits } = admission;
      return mutate(ctx, { uploadId }, async () => {
        const grant = await store.requireConsent(ctx.actor.id);
        const clip = await store.ownedClip(ctx.actor.id, uploadId, grant);
        const duplicate = await store.duplicate(uploadId, ctx.actor.id);
        const accepted = (jobId: string) => ({ status: 202, body: { jobId }, location: `/api/v1/ai-coach/jobs/${jobId}` });
        if (duplicate) return accepted(duplicate);
        if (clip.expires_at && +clip.expires_at <= Date.now()) throw new ApiError("CLIP_UPLOAD_EXPIRED");
        if (clip.status !== "ready") throw new ApiError("CLIP_UPLOAD_INCOMPLETE");
        if (!clip.duration_ms || clip.duration_ms < 3 || clip.duration_ms > limits.maxClipDurationMs ||
          Number(clip.size_bytes) > limits.maxClipBytes) throw new ApiError("CLIP_INVALID");
        const now = Date.now();
        const result = await store.admit(ctx.actor.id, uploadId, admission, now);
        if ("reason" in result) {
          if (result.reason === "quota_exhausted" || result.reason === "user_spend_cap") {
            ctx.response.setHeader("Retry-After", secondsToNextUtcMonth(now));
          }
          throw new ApiError(admissionErrors[result.reason]);
        }
        runner?.dispatch();
        return accepted(result.jobId);
      }, { limited: true, authorize: async (replay) => {
        await store.lock(ctx.actor.id);
        const grant = await store.requireConsent(ctx.actor.id);
        if (clipVideo) {
          const clip = await store.ownedClip(ctx.actor.id, uploadId, grant);
          if (clip.expires_at && +clip.expires_at <= Date.now()) throw new ApiError("CLIP_UPLOAD_EXPIRED");
          if (!await clipVideo.headObject(uploadId)) throw new ApiError("CLIP_UPLOAD_INCOMPLETE");
        }
        if (replay) {
          if (!clipVideo) await store.ownedClip(ctx.actor.id, uploadId, grant);
          await store.job(ctx.actor.id, (replay.body as { jobId: string }).jobId);
        }
      } });
    }),
    ...(["clip", "job"] as const).map((target) => route("DELETE", `/ai-coach/${target}s/:id`, (ctx, rawId) => {
      const id = parse(uuid, rawId).toLowerCase();
      return mutate(ctx, null, async () => {
        await store.lock(ctx.actor.id);
        await store.drop(ctx.actor.id, id, target);
        if (target === "clip") await clipVideo?.hardDelete(id);
        runner?.schedulePurge();
        return noContent;
      });
    })),
    route("GET", "/ai-coach/jobs/:id", async ({ actor }, rawId) => {
      const id = parse(uuid, rawId).toLowerCase();
      let job = await store.job(actor.id, id);
      requireAdult(actor, "MINOR_AI_COACH_RESTRICTED");
      if ((job.status === "queued" || job.status === "running") && +job.deadline_at <= Date.now()) {
        await store.expireOverdue(id, Date.now());
        job = await store.job(actor.id, id);
      }
      const failureCode = job.failure_code === "CONSENT_REVOKED" ? job.failure_code
        : job.status === "failed" ? "ANALYSIS_FAILED" : job.status === "expired" ? "DEADLINE_EXCEEDED" : null;
      return ok({
        id: job.id, uploadId: job.clip_id, status: job.status, admittedAt: job.admitted_at.toISOString(),
        deadlineAt: job.deadline_at.toISOString(), finishedAt: job.finished_at?.toISOString() ?? null, failureCode,
      });
    }),
    route("GET", "/ai-coach/jobs/:id/feedback", async ({ actor }, rawId) => {
      const job = await store.job(actor.id, parse(uuid, rawId).toLowerCase());
      requireAdult(actor, "MINOR_AI_COACH_RESTRICTED");
      const grant = await store.requireConsent(actor.id);
      const clip = await store.ownedClip(actor.id, job.clip_id, grant);
      if (job.status !== "succeeded") throw new ApiError("AI_COACH_FEEDBACK_UNAVAILABLE");
      if (clipVideo && !await clipVideo.headObject(job.clip_id)) throw new ApiError("AI_COACH_FEEDBACK_UNAVAILABLE");
      const feedback = storedFeedback.safeParse(await store.feedback(actor.id, job.id));
      if (!feedback.success || feedback.data.hud.durationMs !== clip.duration_ms) throw new ApiError("AI_COACH_FEEDBACK_UNAVAILABLE");
      return ok({
        ...feedback.data, jobId: job.id, ...issuePlayback(job.clip_id, actor.id, job.id),
      });
    }),
  ];
}
