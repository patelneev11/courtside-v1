import { apiRequest } from "./client";

export type ClipUpload = { id: string; uploadUrl: string; contentType: string; expiresAt: string };
export type ClipJob = {
  id: string; uploadId: string; status: "queued" | "running" | "succeeded" | "failed" | "expired";
  admittedAt: string; deadlineAt: string; finishedAt: string | null;
  failureCode: "ANALYSIS_FAILED" | "DEADLINE_EXCEEDED" | "CONSENT_REVOKED" | null;
};
export type ClipHudFrame = {
  offsetMs: number;
  points: { landmark: string; x: number; y: number }[];
  angles: { joint: string; degrees: number }[];
  racketHeadSpeedMps: number | null;
};
export type StrokePhase = "unit_turn" | "trophy" | "contact" | "follow_through";
type Measurement = { measurementStatus: "measured" | "unavailable"; value: number | null };
export type Biomechanics = Partial<Record<"hipRotationDeg" | "shoulderRotationDeg" | "kneeBendDeg" | "elbowExtensionDeg" |
  "contactPointHeightM" | "tossOffsetM" | "racketHeadSpeedMps", Measurement>>;
export type ClipHud = {
  durationMs: number; frames: ClipHudFrame[]; markers: { offsetMs: number; phase: StrokePhase }[];
  poseFrames?: { timestampMs: number; landmarks: { name: string; x: number; y: number }[] }[];
  strokePhases?: { phase: StrokePhase; timestampMs: number }[];
  biomechanics?: Biomechanics;
};
export type ClipFeedback = {
  jobId: string; summary: string; recommendations: string[];
  playbackUrl: string; playbackExpiresAt: string; hud: ClipHud;
};

const job = (jobId: string) => `/ai-coach/jobs/${encodeURIComponent(jobId)}`;

export async function grantAiCoachConsent(token: string, policyVersion: string, idempotencyKey: string) {
  await apiRequest("/ai-coach/consent", { token, method: "PUT", body: { policyVersion, video: true, health: true }, idempotencyKey });
}

export async function revokeAiCoachConsent(token: string, idempotencyKey: string) {
  await apiRequest("/ai-coach/consent", { token, method: "DELETE", idempotencyKey });
}

export async function createClipUpload(token: string, body: { contentType: string; sizeBytes: number }, idempotencyKey: string) {
  return (await apiRequest<ClipUpload>("/ai-coach/clips/uploads", { token, method: "POST", body, idempotencyKey })).data;
}

export async function deleteClip(token: string, uploadId: string, idempotencyKey: string) {
  await apiRequest(`/ai-coach/clips/${encodeURIComponent(uploadId)}`, { token, method: "DELETE", idempotencyKey });
}

export async function createClipJob(token: string, uploadId: string, idempotencyKey: string) {
  return (await apiRequest<{ jobId: string }>("/ai-coach/jobs", { token, method: "POST", body: { uploadId }, idempotencyKey })).data;
}

export async function getClipJob(token: string, jobId: string) {
  return (await apiRequest<ClipJob>(job(jobId), { token })).data;
}

export async function deleteClipJob(token: string, jobId: string, idempotencyKey: string) {
  await apiRequest(job(jobId), { token, method: "DELETE", idempotencyKey });
}

export async function getClipFeedback(token: string, jobId: string) {
  const feedback = (await apiRequest<ClipFeedback>(`${job(jobId)}/feedback`, { token })).data;
  return { ...feedback, hud: poseHud(feedback.hud) };
}

/** CV jobs (ADR 0009) report pose frames and stroke phases; older results only have `frames` and `markers`. */
function poseHud(hud: ClipHud): ClipHud {
  if (!hud?.poseFrames?.length) return hud;
  const legacy = new Map(hud.frames?.map((frame) => [frame.offsetMs, frame]));
  return {
    ...hud,
    frames: hud.poseFrames.map(({ timestampMs, landmarks }) => ({
      offsetMs: timestampMs,
      points: landmarks.map(({ name, x, y }) => ({ landmark: name, x, y })),
      angles: legacy.get(timestampMs)?.angles ?? [],
      racketHeadSpeedMps: legacy.get(timestampMs)?.racketHeadSpeedMps ?? null,
    })),
    markers: hud.strokePhases?.map(({ phase, timestampMs }) => ({ phase, offsetMs: timestampMs })) ?? hud.markers,
  };
}
