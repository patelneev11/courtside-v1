export type ClipPolicy = {
  maxBytes: number;
  maxDurationMs: number;
  contentTypes: readonly string[];
};

export type ConsentNotice = { version: string; text: string };

const landmarkNames = [
  "nose", "left_eye", "right_eye", "left_ear", "right_ear",
  "left_shoulder", "right_shoulder", "left_elbow", "right_elbow", "left_wrist", "right_wrist",
  "left_hip", "right_hip", "left_knee", "right_knee", "left_ankle", "right_ankle",
] as const;
const legacyPhases = ["unit_turn", "contact", "follow_through"] as const;
const phases = [...legacyPhases, "trophy"] as const;
const chainSegments = ["legs", "hips", "trunk", "arm", "racket"] as const;
const scalarMetrics = [
  "hipRotationDeg", "shoulderRotationDeg", "kneeBendDeg", "elbowExtensionDeg",
  "contactPointHeightM", "tossOffsetM", "racketHeadSpeedMps",
] as const;

export type ClipLandmarkName = (typeof landmarkNames)[number];
export type ClipPoseFrame = {
  frameIndex: number; timestampMs: number;
  landmarks: { name: ClipLandmarkName; x: number; y: number; confidence: number }[];
};
export type ClipHudFrame = {
  offsetMs: number; points: { landmark: string; x: number; y: number }[];
  angles: { joint: string; degrees: number }[]; racketHeadSpeedMps: number | null;
};
export type ClipStrokeMarker = { offsetMs: number; phase: (typeof legacyPhases)[number] };
export type ClipStrokePhase = {
  phase: (typeof phases)[number]; frameIndex: number; timestampMs: number; confidence: number;
};
type Measurement<T> = { measurementStatus: "measured"; value: T } | { measurementStatus: "unavailable"; value: null };
type Peak = { segment: (typeof chainSegments)[number]; timestampMs: number };
type CompatibilityHud = { durationMs: number; frames: ClipHudFrame[]; markers: ClipStrokeMarker[] };
export type LegacyClipHud = CompatibilityHud & { schemaVersion?: never };
export type CvClipHud = CompatibilityHud & {
  schemaVersion: "cv_v1";
  videoMetadata: { durationMs: number; fps: number; width: number; height: number; frameCount: number; supportsByteRanges: true };
  poseFrames: ClipPoseFrame[];
  strokePhases: ClipStrokePhase[];
  biomechanics: Record<(typeof scalarMetrics)[number], Measurement<number> & { frameIndex?: number }> & {
    kineticChainTiming: Measurement<Peak[]>;
  };
};
export type ClipFeedback = {
  jobId: string; summary: string; recommendations: string[]; playbackUrl: string; playbackExpiresAt: string;
  hud: LegacyClipHud | CvClipHud;
};
export type ClipPlayback = { playbackUrl: string; expiresAt: string };
export const maxFrameAngles = 32;
const maxJointLabelLength = 64;

export function approvedClipMediaOrigin() {
  const configured = process.env.NEXT_PUBLIC_AI_COACH_MEDIA_ORIGIN?.trim();
  if (!configured || !URL.canParse(configured)) return;
  const url = new URL(configured);
  if (url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash &&
    url.pathname === "/" && !/\.invalid\.?$/i.test(url.hostname)) return url.origin;
}

function clipMediaUrl(value: string) {
  if (value.startsWith("//") || /[\\\s\p{Cc}]/u.test(value)) return false;
  if (value.startsWith("/")) {
    const url = new URL(value, "https://courtside.invalid");
    return url.origin === "https://courtside.invalid" &&
      /^\/api\/v1\/ai-coach\/clips\/[^/%]+\/playback$/.test(url.pathname) && !url.hash;
  }
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password && !url.hash &&
    !/\.invalid\.?$/i.test(url.hostname) &&
    (url.origin === approvedClipMediaOrigin() || url.origin === globalThis.location?.origin);
}

export function parseClipPlayback(value: unknown): ClipPlayback {
  if (!object(value) || !text(value.playbackUrl) || !clipMediaUrl(value.playbackUrl) || !text(value.expiresAt) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value.expiresAt) ||
    !(Date.parse(value.expiresAt) > Date.now())) throw new Error("Invalid clip playback grant");
  return { playbackUrl: value.playbackUrl, expiresAt: value.expiresAt };
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const index = (value: unknown): value is number => finite(value) && Number.isSafeInteger(value) && value >= 0;
const positiveInteger = (value: unknown): value is number => index(value) && value > 0;
const unit = (value: unknown): value is number => finite(value) && value >= 0 && value <= 1;
const oneOf = (value: unknown, options: readonly string[]) => typeof value === "string" && options.includes(value);
const listed = <T,>(value: unknown, max: number, check: (entry: unknown) => entry is T): value is T[] =>
  Array.isArray(value) && value.length <= max && value.every(check);
const onTimeline = (time: unknown, duration: number): time is number => finite(time) && time >= 0 && time < duration;

function isCompatibilityHud(hud: Record<string, unknown>): hud is Record<string, unknown> & CompatibilityHud {
  const { durationMs, frames, markers } = hud;
  return positiveInteger(durationMs) &&
    listed(frames, 3600, (frame): frame is ClipHudFrame => object(frame) &&
      index(frame.offsetMs) && onTimeline(frame.offsetMs, durationMs) &&
      (frame.racketHeadSpeedMps === null || (finite(frame.racketHeadSpeedMps) && frame.racketHeadSpeedMps >= 0)) &&
      listed(frame.points, 64, (p): p is ClipHudFrame["points"][number] => object(p) && text(p.landmark) && unit(p.x) && unit(p.y)) &&
      listed(frame.angles, maxFrameAngles, (a): a is ClipHudFrame["angles"][number] =>
        object(a) && text(a.joint) && finite(a.degrees) && a.degrees >= 0 && a.degrees <= 360)) &&
    frames.every((frame, i) => !i || frame.offsetMs > frames[i - 1].offsetMs) &&
    listed(markers, 256, (m): m is ClipStrokeMarker => object(m) && index(m.offsetMs) &&
      onTimeline(m.offsetMs, durationMs) && oneOf(m.phase, legacyPhases));
}

function isCvHud(hud: Record<string, unknown> & CompatibilityHud): hud is Record<string, unknown> & CvClipHud {
  const { durationMs, videoMetadata: v, poseFrames, strokePhases, biomechanics: b } = hud;
  if (!object(v) || v.durationMs !== durationMs || !finite(v.fps) || v.fps <= 0 ||
    !positiveInteger(v.width) || !positiveInteger(v.height) || !positiveInteger(v.frameCount) || v.supportsByteRanges !== true ||
    !listed(poseFrames, 3600, (f): f is ClipPoseFrame => object(f) && index(f.frameIndex) &&
      onTimeline(f.timestampMs, durationMs) && listed(f.landmarks, 17, (p): p is ClipPoseFrame["landmarks"][number] =>
        object(p) && oneOf(p.name, landmarkNames) && unit(p.x) && unit(p.y) && unit(p.confidence)) &&
      new Set(f.landmarks.map(({ name }) => name)).size === f.landmarks.length) ||
    poseFrames.length !== v.frameCount ||
    !poseFrames.every((frame, i) => frame.frameIndex === i && (!i || frame.timestampMs >= poseFrames[i - 1].timestampMs)) ||
    !listed(strokePhases, 256, (p): p is ClipStrokePhase => object(p) && index(p.frameIndex) &&
      poseFrames[p.frameIndex]?.timestampMs === p.timestampMs && onTimeline(p.timestampMs, durationMs) &&
      oneOf(p.phase, phases) && unit(p.confidence)) ||
    !strokePhases.every((phase, i) => !i || phase.frameIndex >= strokePhases[i - 1].frameIndex) ||
    !object(b)) return false;
  if (!scalarMetrics.every((metric) => {
    const m = b[metric];
    return object(m) && (m.frameIndex === undefined || (index(m.frameIndex) && m.frameIndex < poseFrames.length)) &&
      (m.measurementStatus === "unavailable" ? m.value === null : m.measurementStatus === "measured" && finite(m.value));
  })) return false;
  const chain = b.kineticChainTiming;
  return object(chain) && (chain.measurementStatus === "unavailable" ? chain.value === null :
    chain.measurementStatus === "measured" &&
    listed(chain.value, 5, (peak): peak is Peak => object(peak) &&
      oneOf(peak.segment, chainSegments) && onTimeline(peak.timestampMs, durationMs)) &&
    chain.value.length > 0 && chain.value.every((peak, i, peaks) => !i || peak.timestampMs >= peaks[i - 1].timestampMs));
}

export function parseClipFeedback(value: unknown): ClipFeedback {
  if (!object(value) || !text(value.jobId) || !text(value.summary) || !Array.isArray(value.recommendations) ||
    !value.recommendations.slice(0, 8).every(text) ||
    !object(value.hud) || !isCompatibilityHud(value.hud)) throw new Error("Invalid clip feedback");
  const { hud, jobId } = value;
  const { playbackUrl, expiresAt: playbackExpiresAt } = parseClipPlayback({ playbackUrl: value.playbackUrl, expiresAt: value.playbackExpiresAt });
  const summary = value.summary.slice(0, 2000);
  const recommendations = value.recommendations.slice(0, 8).map((item: string) => item.slice(0, 400));
  const frames = hud.frames.map((frame) => ({ ...frame, angles: frame.angles.map(({ joint, degrees }) =>
    ({ joint: joint.slice(0, maxJointLabelLength), degrees })) }));
  if (hud.schemaVersion === "cv_v1" && isCvHud(hud)) return { jobId, summary, recommendations, playbackUrl, playbackExpiresAt, hud: { ...hud, frames } };
  if (["schemaVersion", "videoMetadata", "poseFrames", "strokePhases", "biomechanics"].some((key) => key in hud)) {
    throw new Error("Invalid clip HUD");
  }
  const { durationMs, markers } = hud;
  return { jobId, summary, recommendations, playbackUrl, playbackExpiresAt, hud: { durationMs, frames, markers } };
}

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
