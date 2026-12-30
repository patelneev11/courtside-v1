import { z } from 'zod';

const index = z.number().int().nonnegative();
const timestamp = z.number().nonnegative();
const unit = z.number().min(0).max(1);
const duration = z.number().int().positive().max(60_000);
const dimension = z.number().int().positive().max(3840);
const racketSpeed = z.number().nonnegative().max(100);
const legacyPhase = z.enum(['unit_turn', 'contact', 'follow_through']);
export const cocoLandmarkSchema = z.enum([
  'nose', 'left_eye', 'right_eye', 'left_ear', 'right_ear',
  'left_shoulder', 'right_shoulder', 'left_elbow', 'right_elbow', 'left_wrist', 'right_wrist',
  'left_hip', 'right_hip', 'left_knee', 'right_knee', 'left_ankle', 'right_ankle',
]);

export const clipHudPointSchema = z.strictObject({ landmark: z.string().min(1), x: unit, y: unit });
export const clipHudAngleSchema = z.strictObject({ joint: z.string().min(1), degrees: z.number().min(0).max(360) });
export const clipHudFrameSchema = z.strictObject({
  offsetMs: index, points: z.array(clipHudPointSchema).max(64),
  angles: z.array(clipHudAngleSchema).max(32), racketHeadSpeedMps: racketSpeed.nullable(),
});
const legacyMarker = z.strictObject({ offsetMs: index, phase: legacyPhase });
export const clipStrokeMarkerSchema = z.strictObject({
  frameIndex: index, timestampMs: timestamp, confidence: unit,
  phase: z.enum(['unit_turn', 'trophy', 'contact', 'follow_through']),
});

const compatibility = {
  durationMs: duration, frames: z.array(clipHudFrameSchema).max(3600), markers: z.array(legacyMarker).max(256),
};
export const cvClipHudShape = z.strictObject({
  ...compatibility,
  schemaVersion: z.literal('cv_v1'),
  videoMetadata: z.strictObject({
    durationMs: duration, fps: z.number().positive().max(120), width: dimension, height: dimension,
    frameCount: z.number().int().positive().max(3600), supportsByteRanges: z.literal(true),
  }).refine(({ width, height }) => width * height <= 3840 * 2160),
  poseFrames: z.array(z.strictObject({
    frameIndex: index, timestampMs: timestamp,
    landmarks: z.array(z.strictObject({ name: cocoLandmarkSchema, x: unit, y: unit, confidence: unit })).max(17)
      .refine((points) => new Set(points.map(({ name }) => name)).size === points.length),
  })).min(1).max(3600),
  strokePhases: z.array(clipStrokeMarkerSchema).max(256),
  biomechanics: z.strictObject({
    hipRotationDeg: scalar(z.number().min(-360).max(360)),
    shoulderRotationDeg: scalar(z.number().min(-360).max(360)),
    kneeBendDeg: scalar(z.number().min(0).max(180)),
    elbowExtensionDeg: scalar(z.number().min(0).max(180)),
    contactPointHeightM: scalar(z.number().nonnegative()), tossOffsetM: scalar(z.number()),
    racketHeadSpeedMps: scalar(racketSpeed),
    kineticChainTiming: z.discriminatedUnion('measurementStatus', [
      z.strictObject({ measurementStatus: z.literal('unavailable'), value: z.null() }),
      z.strictObject({
        measurementStatus: z.literal('measured'),
        value: z.array(z.strictObject({
          segment: z.enum(['legs', 'hips', 'trunk', 'arm', 'racket']), timestampMs: timestamp,
        })).min(1).max(5),
      }),
    ]),
  }),
});

function scalar(value: z.ZodNumber) {
  return z.discriminatedUnion('measurementStatus', [
    z.strictObject({ measurementStatus: z.literal('unavailable'), value: z.null(), frameIndex: index.optional() }),
    z.strictObject({ measurementStatus: z.literal('measured'), value, frameIndex: index.optional() }),
  ]);
}

export function cvTimelineFits({ durationMs, frames, markers, videoMetadata, poseFrames, strokePhases, biomechanics }:
  z.infer<typeof cvClipHudShape>) {
  if (durationMs !== videoMetadata.durationMs || poseFrames.length !== videoMetadata.frameCount ||
    !frames.every((f, i) => f.offsetMs < durationMs && (i === 0 || f.offsetMs > frames[i - 1]!.offsetMs)) ||
    !markers.every((m) => m.offsetMs < durationMs) ||
    !poseFrames.every((f, i) => f.frameIndex === i && f.timestampMs < durationMs &&
      (i === 0 || f.timestampMs >= poseFrames[i - 1]!.timestampMs)) ||
    !strokePhases.every((p, i) => poseFrames[p.frameIndex]?.timestampMs === p.timestampMs &&
      (i === 0 || p.frameIndex >= strokePhases[i - 1]!.frameIndex))) return false;
  return Object.values(biomechanics).every((m) =>
    !('frameIndex' in m) || m.frameIndex === undefined || m.frameIndex < poseFrames.length) &&
    (biomechanics.kineticChainTiming.value?.every((p, i, peaks) =>
      p.timestampMs < durationMs && (i === 0 || p.timestampMs >= peaks[i - 1]!.timestampMs)) ?? true);
}

export const cvClipHudSchema = cvClipHudShape.refine(cvTimelineFits, 'Invalid CV playback timeline');
export const clipHudSchema = cvClipHudSchema;
export type ClipHud = z.infer<typeof cvClipHudSchema>;
export type CvClipHud = ClipHud;
export type ClipHudPoint = z.infer<typeof clipHudPointSchema>;
export type ClipHudAngle = z.infer<typeof clipHudAngleSchema>;
export type ClipHudFrame = z.infer<typeof clipHudFrameSchema>;
export type ClipStrokeMarker = z.infer<typeof clipStrokeMarkerSchema>;
