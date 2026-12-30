import { inspectClip } from "./clip-inspect";
import type { PickedClip } from "./clip-picker";

export type ClipPolicy = { contentTypes: string[]; maxBytes: number; maxDurationMs: number };
export type ConsentNotice = { version: string; text: string };

export async function fetchConsentNotice(staleVersion?: string): Promise<ConsentNotice | undefined> {
  const url = process.env.EXPO_PUBLIC_AI_COACH_CONSENT_NOTICE_URL?.trim();
  if (!url?.startsWith("https://")) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, { credentials: "omit", cache: "no-store", signal: controller.signal });
    if (!response.ok) return;
    const notice = await response.json() as Partial<ConsentNotice> | null;
    if (typeof notice?.version !== "string" || typeof notice.text !== "string") return;
    const version = notice.version.trim();
    const text = notice.text.trim();
    if (version && version.length <= 64 && version !== staleVersion && text) return { version, text };
  } catch {
    return;
  } finally {
    clearTimeout(timer);
  }
}

// A Map, so inherited names such as "constructor" are never accepted as a type.
const containers = new Map<string, { extension: string; container: "mp4" | "webm" }>([
  ["video/mp4", { extension: "mp4", container: "mp4" }],
  ["video/quicktime", { extension: "mov", container: "mp4" }],
  ["video/webm", { extension: "webm", container: "webm" }],
]);

/** Declared type, file name, size, container bytes and duration must all agree with the policy. */
export async function clipAllowed(clip: PickedClip, policy: ClipPolicy) {
  const expected = containers.get(clip.type);
  if (!expected || !policy.contentTypes.includes(clip.type) || !(clip.size > 0 && clip.size <= policy.maxBytes) ||
    !clip.name.toLowerCase().endsWith(`.${expected.extension}`)) return false;
  const facts = await inspectClip(clip.read, clip.size);
  return !!facts && facts.durationMs <= policy.maxDurationMs &&
    (facts.container === expected.container || (facts.container === "mov" && clip.type === "video/quicktime"));
}

export function clipPolicy(): ClipPolicy | null {
  // Configuration can narrow the accepted formats, never widen them.
  const contentTypes = String(process.env.EXPO_PUBLIC_AI_COACH_CLIP_CONTENT_TYPES ?? "").split(",").map((type: string) => type.trim())
    .filter((type) => containers.has(type));
  const maxBytes = Number(process.env.EXPO_PUBLIC_AI_COACH_MAX_CLIP_BYTES);
  const maxDurationMs = Number(process.env.EXPO_PUBLIC_AI_COACH_MAX_CLIP_DURATION_MS);
  if (!contentTypes.length || !(maxBytes > 0 && Number.isFinite(maxBytes)) || !(maxDurationMs > 0 && Number.isFinite(maxDurationMs))) return null;
  return { contentTypes, maxBytes, maxDurationMs };
}

const amount = (value: number) => new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value);

export const clipSize = (bytes: number) => bytes >= 1_000_000 ? `${amount(bytes / 1_000_000)} MB` : `${amount(bytes / 1000)} KB`;

export const clipLimits = (policy: ClipPolicy) =>
  `Accepted formats: ${policy.contentTypes.map((type) => type.replace("video/", "")).join(", ")}. ` +
  `Up to ${clipSize(policy.maxBytes)} and ${amount(policy.maxDurationMs / 1000)} seconds.`;
