/** Fixed by ADR 0006. Every other limit is supplied by the caller. */
export const CLIP_DEADLINE_MS = 120_000;
export const CLIP_ATTEMPT_TIMEOUT_MS = 90_000;
export const MAX_ATTEMPTS = 2;

export const MAX_PROVIDER_RESULT_BYTES = 256 * 1024;
export const MAX_CV_PROVIDER_RESULT_BYTES = 16 * 1024 * 1024;
export const MAX_HUD_STROKES = 64;
export const MAX_SWING_POINTS_PER_STROKE = 256;
