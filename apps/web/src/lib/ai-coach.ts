export type ClipPolicy = {
  maxBytes: number;
  maxDurationMs: number;
  contentTypes: readonly string[];
};

export type ConsentNotice = { version: string; text: string };

export async function fetchConsentNotice(staleVersion?: string): Promise<ConsentNotice | undefined> {
  const url = process.env.NEXT_PUBLIC_AI_COACH_CONSENT_NOTICE_URL?.trim();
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

export function configuredClipPolicy(): ClipPolicy | null {
  const maxBytes = Number(process.env.NEXT_PUBLIC_AI_COACH_MAX_CLIP_BYTES);
  const maxDurationMs = Number(process.env.NEXT_PUBLIC_AI_COACH_MAX_CLIP_DURATION_MS);
  const contentTypes = (process.env.NEXT_PUBLIC_AI_COACH_CLIP_CONTENT_TYPES ?? "").split(",").map((type) => type.trim()).filter(Boolean);
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !Number.isSafeInteger(maxDurationMs) || maxDurationMs <= 0 ||
    !contentTypes.length || !contentTypes.every((type) => /^video\/[\w.+-]+$/.test(type))) return null;
  return { maxBytes, maxDurationMs, contentTypes };
}

export function clipSize(bytes: number) {
  const [amount, unit] = bytes < 1_000 ? [bytes, "B"] : bytes < 1_000_000 ? [bytes / 1_000, "KB"] : [bytes / 1_000_000, "MB"];
  return `${Number(amount).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${unit}`;
}

export function clipDuration(ms: number) {
  return `${(ms / 1_000).toLocaleString(undefined, { maximumFractionDigits: 3 })} seconds`;
}

export function validateClip(file: File, durationMs: number | null, policy: ClipPolicy) {
  if (!file.size || !policy.contentTypes.includes(file.type)) return "Choose a supported video file.";
  if (file.size > policy.maxBytes) return `This clip is larger than ${clipSize(policy.maxBytes)}.`;
  if (durationMs !== null && durationMs > policy.maxDurationMs) return `This clip is longer than ${clipDuration(policy.maxDurationMs)}.`;
}

export function readClipDuration(file: File, signal: AbortSignal): Promise<number | null> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    const url = URL.createObjectURL(file);
    const finish = (durationMs: number | null) => {
      video.onloadedmetadata = video.onerror = null;
      video.removeAttribute("src");
      URL.revokeObjectURL(url);
      signal.removeEventListener("abort", abort);
      resolve(durationMs);
    };
    const abort = () => finish(null);
    signal.addEventListener("abort", abort, { once: true });
    video.preload = "metadata";
    video.onloadedmetadata = () => finish(Number.isFinite(video.duration) ? video.duration * 1_000 : null);
    video.onerror = abort;
    video.src = url;
  });
}

export function retryAt(value?: string) {
  if (!value) return undefined;
  const date = /^\d+$/.test(value) ? Date.now() + Number(value) * 1_000 : Date.parse(value);
  return Number.isFinite(new Date(date).getTime()) ? date : undefined;
}
