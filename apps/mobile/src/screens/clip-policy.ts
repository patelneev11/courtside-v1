export type ClipPolicy = { contentTypes: string[]; maxBytes: number; maxDurationMs: number; consentVersion: string };
export type ConsentNotice = { version: string; text: string };

export async function refreshConsentNotice(staleVersion: string): Promise<ConsentNotice | undefined> {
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

export function clipPolicy(): ClipPolicy | null {
  const contentTypes = String(process.env.EXPO_PUBLIC_AI_COACH_CLIP_CONTENT_TYPES ?? "").split(",").map((type: string) => type.trim()).filter(Boolean);
  const maxBytes = Number(process.env.EXPO_PUBLIC_AI_COACH_MAX_CLIP_BYTES);
  const maxDurationMs = Number(process.env.EXPO_PUBLIC_AI_COACH_MAX_CLIP_DURATION_MS);
  const consentVersion = process.env.EXPO_PUBLIC_AI_COACH_CONSENT_VERSION?.trim();
  if (!contentTypes.length || !(maxBytes > 0) || !(maxDurationMs > 0) || !consentVersion || consentVersion.length > 64) return null;
  return { contentTypes, maxBytes, maxDurationMs, consentVersion };
}

const amount = (value: number) => new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value);

export const clipSize = (bytes: number) => bytes >= 1_000_000 ? `${amount(bytes / 1_000_000)} MB` : `${amount(bytes / 1000)} KB`;

export const clipLimits = (policy: ClipPolicy) =>
  `Accepted formats: ${policy.contentTypes.map((type) => type.replace("video/", "")).join(", ")}. ` +
  `Up to ${clipSize(policy.maxBytes)} and ${amount(policy.maxDurationMs / 1000)} seconds.`;
