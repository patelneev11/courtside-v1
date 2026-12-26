import type { ClipAnalysisJob } from "@courtside/ai-coach";

export function hud(durationMs: number, result: ClipAnalysisJob["result"]) {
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
