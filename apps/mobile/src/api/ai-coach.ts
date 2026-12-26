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
export type StrokePhase = "unit_turn" | "contact" | "follow_through";
export type ClipHud = { durationMs: number; frames: ClipHudFrame[]; markers: { offsetMs: number; phase: StrokePhase }[] };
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
  return (await apiRequest<ClipFeedback>(`${job(jobId)}/feedback`, { token })).data;
}
