import { z } from 'zod';
import { feedbackMatchesInjuryPolicy } from './safety.js';
import { feedbackCodesSchema, strokeSchema } from './schema.js';
import { cocoLandmarkSchema, cvClipHudShape, cvTimelineFits, type ClipHud } from './cv-hud-contract.js';

export {
  clipHudSchema, cvClipHudSchema, clipHudPointSchema, clipHudAngleSchema, clipHudFrameSchema, clipStrokeMarkerSchema,
  type ClipHud, type CvClipHud, type ClipHudPoint, type ClipHudAngle, type ClipHudFrame, type ClipStrokeMarker,
} from './cv-hud-contract.js';

const offset = z.number().int().nonnegative();
const coordinate = z.number().finite().min(0).max(1);

export const JARVIS_SKELETON_CONNECTIONS = [
  ['left_shoulder', 'right_shoulder'], ['left_hip', 'right_hip'],
  ['left_shoulder', 'left_hip'], ['right_shoulder', 'right_hip'],
  ['left_shoulder', 'left_elbow'], ['right_shoulder', 'right_elbow'],
  ['left_elbow', 'left_wrist'], ['right_elbow', 'right_wrist'],
  ['left_hip', 'left_knee'], ['right_hip', 'right_knee'],
  ['left_knee', 'left_ankle'], ['right_knee', 'right_ankle'],
] as const;

export const jarvisHudPayloadSchema = cvClipHudShape.extend({
  status: z.literal('analyzed'),
  fps: z.number().finite().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  analyzedFrames: z.number().int().positive().max(3600),
  detectedPoseFrames: z.number().int().positive().max(3600),
  meanPoseConfidence: coordinate,
  strokes: z.array(strokeSchema.omit({ contactPointHeightCm: true, racketHeadSpeedKph: true })).max(64),
  swingArc: z.array(z.strictObject({ offsetMs: offset, x: coordinate, y: coordinate })).max(3600),
  skeletonConnections: z.array(z.tuple([cocoLandmarkSchema, cocoLandmarkSchema])).max(64),
  feedback: feedbackCodesSchema,
  safety: z.strictObject({
    statedInjuryCount: z.number().int().min(0).max(10),
    professionalReferral: z.boolean(),
  }),
}).refine(cvTimelineFits, 'Invalid CV playback timeline')
  .refine(({ analyzedFrames, poseFrames, detectedPoseFrames, fps, width, height, videoMetadata }) =>
    fps === videoMetadata.fps && width === videoMetadata.width && height === videoMetadata.height &&
    analyzedFrames === poseFrames.length &&
    detectedPoseFrames === poseFrames.filter((frame) => frame.landmarks.length > 0).length, 'Invalid frame counts or metadata')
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
  const { durationMs, frames, markers, schemaVersion, videoMetadata, poseFrames, strokePhases, biomechanics } =
    jarvisHudPayloadSchema.parse(payload);
  return { durationMs, frames, markers, schemaVersion, videoMetadata, poseFrames, strokePhases, biomechanics };
}
