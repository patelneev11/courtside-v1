import { z } from 'zod';
import { feedbackMatchesInjuryPolicy } from './safety.js';
import { providerResultSchema } from './schema.js';

const offset = z.number().int().nonnegative();
const coordinate = z.number().finite().min(0).max(1);

export const clipHudPointSchema = z.strictObject({
  landmark: z.string().min(1),
  x: coordinate,
  y: coordinate,
});

export const clipHudAngleSchema = z.strictObject({
  joint: z.string().min(1),
  degrees: z.number().finite().min(0).max(360),
});

export const clipHudFrameSchema = z.strictObject({
  offsetMs: offset,
  points: z.array(clipHudPointSchema).max(64),
  angles: z.array(clipHudAngleSchema).max(32),
  racketHeadSpeedMps: z.number().finite().nonnegative().nullable(),
});

export const clipStrokeMarkerSchema = z.strictObject({
  offsetMs: offset,
  phase: z.enum(['unit_turn', 'contact', 'follow_through']),
});

const clipHudShape = z.strictObject({
  durationMs: z.number().int().positive(),
  frames: z.array(clipHudFrameSchema).max(3600),
  markers: z.array(clipStrokeMarkerSchema).max(256),
});

function offsetsFit({ durationMs, frames, markers }: z.infer<typeof clipHudShape>) {
  return frames.every((frame, i) => frame.offsetMs < durationMs &&
    (i === 0 || frame.offsetMs > frames[i - 1]!.offsetMs)) &&
    markers.every((marker) => marker.offsetMs < durationMs);
}

export const clipHudSchema = clipHudShape.refine(offsetsFit, 'Invalid frame or marker offsets');

export type ClipHudPoint = z.infer<typeof clipHudPointSchema>;
export type ClipHudAngle = z.infer<typeof clipHudAngleSchema>;
export type ClipHudFrame = z.infer<typeof clipHudFrameSchema>;
export type ClipStrokeMarker = z.infer<typeof clipStrokeMarkerSchema>;
export type ClipHud = z.infer<typeof clipHudSchema>;

export const JARVIS_SKELETON_CONNECTIONS = [
  ['left_shoulder', 'right_shoulder'], ['left_hip', 'right_hip'],
  ['left_shoulder', 'left_hip'], ['right_shoulder', 'right_hip'],
  ['left_shoulder', 'left_elbow'], ['right_shoulder', 'right_elbow'],
  ['left_elbow', 'left_wrist'], ['right_elbow', 'right_wrist'],
  ['left_hip', 'left_knee'], ['right_hip', 'right_knee'],
  ['left_knee', 'left_ankle'], ['right_knee', 'right_ankle'],
  ['left_ankle', 'left_foot_index'], ['right_ankle', 'right_foot_index'],
] as const;

export const jarvisHudPayloadSchema = clipHudShape.extend({
  status: z.literal('analyzed'),
  fps: z.number().finite().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  analyzedFrames: z.number().int().positive().max(3600),
  detectedPoseFrames: z.number().int().positive().max(3600),
  meanPoseConfidence: coordinate,
  strokes: providerResultSchema.shape.strokes,
  swingArc: z.array(z.strictObject({ offsetMs: offset, x: coordinate, y: coordinate })).max(3600),
  skeletonConnections: z.array(z.tuple([z.string().min(1), z.string().min(1)])).max(64),
  feedback: providerResultSchema.shape.feedback,
  safety: z.strictObject({
    statedInjuryCount: z.number().int().min(0).max(10),
    professionalReferral: z.boolean(),
  }),
}).refine(offsetsFit, 'Invalid frame or marker offsets')
  .refine(({ analyzedFrames, frames, detectedPoseFrames }) => analyzedFrames === frames.length &&
    detectedPoseFrames === frames.filter((frame) => frame.points.length > 0).length, 'Invalid frame counts')
  .refine(({ durationMs, strokes, markers, swingArc, frames }) => {
    const offsets = new Set(frames.map((frame) => frame.offsetMs));
    const phases = strokes.flatMap((stroke) => stroke.phases);
    return markers.length === phases.length &&
      markers.every((marker, i) => marker.offsetMs === phases[i]!.atMs && marker.phase === phases[i]!.name &&
        offsets.has(marker.offsetMs)) &&
      strokes.every((stroke) => stroke.swingPath.every((point) => offsets.has(point.atMs))) &&
      swingArc.every((point, i) => point.offsetMs < durationMs && offsets.has(point.offsetMs) &&
        (i === 0 || point.offsetMs > swingArc[i - 1]!.offsetMs));
  }, 'Invalid stroke or swing offsets')
  .refine(({ feedback, safety }) => safety.professionalReferral === (safety.statedInjuryCount > 0) &&
    feedbackMatchesInjuryPolicy(feedback, safety.statedInjuryCount), 'Invalid injury policy');

export type JarvisHudPayload = z.infer<typeof jarvisHudPayloadSchema>;

export const noVideoHudStateSchema = z.strictObject({
  status: z.literal('no_video_uploaded'),
  hud: z.null(),
  strokes: z.tuple([]),
  feedback: z.tuple([]),
  reason: z.literal('NO_VIDEO_UPLOADED'),
});

export type NoVideoHudState = z.infer<typeof noVideoHudStateSchema>;

export function emptyJarvisHudState(): NoVideoHudState {
  return { status: 'no_video_uploaded', hud: null, strokes: [], feedback: [], reason: 'NO_VIDEO_UPLOADED' };
}

export function toOpenApiClipHud(payload: JarvisHudPayload): ClipHud {
  const { durationMs, frames, markers } = jarvisHudPayloadSchema.parse(payload);
  return { durationMs, frames, markers };
}
