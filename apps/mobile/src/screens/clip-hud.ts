import type { ClipHud, ClipHudFrame, StrokePhase } from "../api/ai-coach";

export const phaseNames: Record<StrokePhase, string> = { unit_turn: "Unit turn", trophy: "Trophy", contact: "Contact", follow_through: "Follow-through" };
const maxRacketSpeedMps = 100;

const within = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;

/** Drops anything that isn't an in-clip, finite, plausible reading. */
export function validHud(hud: ClipHud): ClipHud {
  const durationMs = within(hud?.durationMs, 1, Number.MAX_SAFE_INTEGER) ? hud.durationMs : 0;
  let last = -1;
  const frames: ClipHudFrame[] = [];
  for (const frame of (Array.isArray(hud?.frames) ? hud.frames : []).slice(0, 3600)) {
    if (!frame || !within(frame.offsetMs, 0, durationMs - 1) || frame.offsetMs <= last) continue;
    last = frame.offsetMs;
    frames.push({
      offsetMs: frame.offsetMs,
      points: (Array.isArray(frame.points) ? frame.points : []).slice(0, 64).filter((point) => typeof point?.landmark === "string" && point.landmark.length <= 40 && within(point.x, 0, 1) && within(point.y, 0, 1)),
      angles: (Array.isArray(frame.angles) ? frame.angles : []).slice(0, 32).filter((angle) => within(angle?.degrees, 0, 360) && typeof angle.joint === "string" && !!angle.joint && angle.joint.length <= 40),
      racketHeadSpeedMps: within(frame.racketHeadSpeedMps, 0, maxRacketSpeedMps) ? frame.racketHeadSpeedMps : null,
    });
  }
  const markers = (Array.isArray(hud?.markers) ? hud.markers : []).slice(0, 256)
    .filter((marker) => within(marker?.offsetMs, 0, durationMs - 1) && marker.phase in phaseNames);
  return { durationMs, frames, markers, biomechanics: hud?.biomechanics };
}

export function nearestFrame(frames: ClipHudFrame[], offsetMs: number) {
  let best = 0;
  frames.forEach((frame, index) => {
    if (Math.abs(frame.offsetMs - offsetMs) < Math.abs(frames[best].offsetMs - offsetMs)) best = index;
  });
  return best;
}

export const clipSeconds = (offsetMs: number) => `${(offsetMs / 1000).toFixed(2)} s`;

export function jointName(joint: string) {
  const words = joint.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase().slice(0, 40);
  return words.charAt(0).toUpperCase() + words.slice(1);
}

type Point = { x: number; y: number };
export type Shape = { from: Point; to: Point; width: number };

/** Filled body shapes for a frame, or null when the torso landmarks aren't present. */
export function silhouette(frame: ClipHudFrame, width: number, height: number): { body: Shape[]; head: Point & { size: number } } | null {
  const points = new Map(frame.points.map((point) => [
    point.landmark.replace(/[^a-z]/gi, "").toLowerCase(), { x: point.x * width, y: point.y * height },
  ]));
  const at = (name: string) => points.get(name);
  const leftShoulder = at("leftshoulder"), rightShoulder = at("rightshoulder"), leftHip = at("lefthip"), rightHip = at("righthip");
  if (!leftShoulder || !rightShoulder || !leftHip || !rightHip) return null;
  const middle = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const neck = middle(leftShoulder, rightShoulder), pelvis = middle(leftHip, rightHip);
  const torso = Math.max(Math.hypot(neck.x - pelvis.x, neck.y - pelvis.y), 1);
  const body: Shape[] = [
    { from: neck, to: pelvis, width: torso * 0.5 },
    { from: leftShoulder, to: leftHip, width: torso * 0.3 },
    { from: rightShoulder, to: rightHip, width: torso * 0.3 },
    { from: leftShoulder, to: rightShoulder, width: torso * 0.34 },
    { from: leftHip, to: rightHip, width: torso * 0.38 },
  ];
  for (const side of ["left", "right"]) {
    const limbs = [["shoulder", "elbow", 0.26], ["elbow", "wrist", 0.2], ["hip", "knee", 0.36], ["knee", "ankle", 0.26]] as const;
    for (const [start, end, scale] of limbs) {
      const from = at(side + start), to = at(side + end);
      if (from && to) body.push({ from, to, width: torso * scale });
    }
  }
  const nose = at("nose") ?? { x: neck.x + (neck.x - pelvis.x) * 0.35, y: neck.y + (neck.y - pelvis.y) * 0.35 };
  return { body, head: { ...nose, size: torso * 0.42 } };
}
