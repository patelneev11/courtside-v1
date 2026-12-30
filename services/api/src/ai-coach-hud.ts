import type { ClipAnalysisJob } from "@courtside/ai-coach";
import { z } from "zod";

const offsetMs = z.number().int().nonnegative();
const coordinate = z.number().min(0).max(1);
export const legacyClipHudSchema = z.object({
  durationMs: z.number().int().positive(),
  frames: z.array(z.object({
    offsetMs,
    points: z.array(z.object({ landmark: z.string().min(1), x: coordinate, y: coordinate })).max(64),
    angles: z.array(z.object({ joint: z.string().min(1), degrees: z.number().min(0).max(360) })).max(32),
    racketHeadSpeedMps: z.number().nonnegative().nullable(),
  })).max(3600),
  markers: z.array(z.object({ offsetMs, phase: z.enum(["unit_turn", "contact", "follow_through"]) })).max(256),
}).refine(({ durationMs, frames, markers }) =>
  frames.every((frame, i) => frame.offsetMs < durationMs && (!i || frames[i - 1].offsetMs < frame.offsetMs)) &&
  markers.every((marker) => marker.offsetMs < durationMs));

export function hud(durationMs: number, result: ClipAnalysisJob["result"]) {
  if (result?.hud) return result.hud;
  const frames = new Map<number, {
    offsetMs: number; points: { landmark: string; x: number; y: number }[];
    angles: { joint: string; degrees: number }[]; racketHeadSpeedMps: number | null;
  }>();
  const markers: { offsetMs: number; phase: "unit_turn" | "contact" | "follow_through" }[] = [];
  for (const stroke of result?.strokes ?? []) {
    for (const phase of stroke.phases) markers.push({ offsetMs: phase.atMs, phase: phase.name });
    for (const { atMs, x, y } of stroke.swingPath) {
      if (frames.has(atMs)) continue;
      const contact = stroke.phases.find((phase) => phase.name === "contact")?.atMs === atMs;
      frames.set(atMs, {
        offsetMs: atMs, points: [{ landmark: "racket_head", x, y }],
        angles: contact ? Object.entries(stroke.angles).map(([joint, degrees]) => ({ joint, degrees: Math.abs(degrees) })) : [],
        racketHeadSpeedMps: contact ? stroke.racketHeadSpeedKph / 3.6 : null,
      });
    }
  }
  return {
    durationMs,
    frames: [...frames.values()].sort((a, b) => a.offsetMs - b.offsetMs).slice(0, 3600),
    markers: markers.sort((a, b) => a.offsetMs - b.offsetMs).slice(0, 256),
  };
}
