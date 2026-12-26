import { apiRequest } from "./client";
import { withQuery, type Page, type PageQuery } from "./pagination";

export type SafetyTarget = { kind: "profile" | "feed_post" | "gauntlet_run" | "match"; id: string };
export type SafetyFeedCommentTarget = { kind: "feed_comment"; id: string };
export type SafetyReportReason = "harassment" | "unsafe_conduct" | "inappropriate_content" | "other";
export type CreateSafetyReportInput = {
  target: SafetyTarget | SafetyFeedCommentTarget;
  reason: SafetyReportReason;
  details?: string;
};

export type SafetyBlock = { id: string };
export type SafetyBlockSummary = { id: string; displayLabel: string | null; createdAt: string };
export type SafetyReportReceipt = { id: string };

export async function listSafetyBlocks(token: string, query: PageQuery = {}) {
  return (await apiRequest<Page<SafetyBlockSummary>>(withQuery("/safety/blocks", query), { token })).data;
}

export async function createSafetyBlock(token: string, body: SafetyTarget, idempotencyKey: string) {
  return (await apiRequest<SafetyBlock>("/safety/blocks", { token, method: "POST", body, idempotencyKey })).data;
}

export async function deleteSafetyBlock(token: string, blockId: string, idempotencyKey: string) {
  await apiRequest(`/safety/blocks/${encodeURIComponent(blockId)}`, { token, method: "DELETE", idempotencyKey });
}

export async function createSafetyReport(token: string, body: CreateSafetyReportInput, idempotencyKey: string) {
  return (await apiRequest<SafetyReportReceipt>("/safety/reports", { token, method: "POST", body, idempotencyKey })).data;
}
