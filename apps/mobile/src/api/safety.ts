import { withQuery, type Page, type PageQuery } from "./bookings";
import { apiRequest } from "./client";

export type SafetyTarget = { kind: "profile" | "feed_post" | "gauntlet_run" | "match"; id: string };
export type ReportReason = "harassment" | "unsafe_conduct" | "inappropriate_content" | "other";
export type SafetyBlock = { id: string; displayLabel: string | null; createdAt: string };
type Receipt = { id: string };

export async function listBlocks(token: string, query: PageQuery = {}) {
  return (await apiRequest<Page<SafetyBlock>>(withQuery("/safety/blocks", query), { token })).data;
}
export async function blockPlayer(token: string, target: SafetyTarget, idempotencyKey: string) {
  return (await apiRequest<Receipt>("/safety/blocks", { token, method: "POST", body: target, idempotencyKey })).data;
}
export async function removeBlock(token: string, id: string, idempotencyKey: string) {
  await apiRequest<null>(`/safety/blocks/${encodeURIComponent(id)}`, { token, method: "DELETE", idempotencyKey });
}
export async function reportPlayer(token: string, body: {
  target: SafetyTarget | { kind: "feed_comment"; id: string }; reason: ReportReason; details?: string;
}, idempotencyKey: string) {
  return (await apiRequest<Receipt>("/safety/reports", { token, method: "POST", body, idempotencyKey })).data;
}
