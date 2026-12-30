import { useState } from "react";
import { Text, View } from "react-native";
import type { ClipHudFrame } from "../api/ai-coach";
import { mono } from "../design/brand";
import { hud } from "../design/tokens";

export type HudLayer = "Skeleton" | "Swing path" | "Angles";

type Point = { x: number; y: number };
const colors = hud.night;
const key = (name: string) => name.replace(/[^a-z]/gi, "").toLowerCase();
const bones = [
  ["leftshoulder", "rightshoulder"], ["leftshoulder", "lefthip"], ["rightshoulder", "righthip"], ["lefthip", "righthip"],
  ...["left", "right"].flatMap((side) => [["shoulder", "elbow"], ["elbow", "wrist"], ["hip", "knee"], ["knee", "ankle"], ["ankle", "footindex"]]
    .map(([from, to]) => [side + from, side + to])),
];

/** Where a contain-fitted video actually draws inside its box. */
export function videoRect(box: { width: number; height: number }, video?: { width: number; height: number }) {
  if (!video?.width || !video.height) return { left: 0, top: 0, ...box };
  const scale = Math.min(box.width / video.width, box.height / video.height);
  const width = video.width * scale, height = video.height * scale;
  return { left: (box.width - width) / 2, top: (box.height - height) / 2, width, height };
}

/** The wrist that travels furthest in the clip is taken as the racket hand. */
export function swingPath(frames: ClipHudFrame[], untilMs: number) {
  const trail = (wrist: string) => frames.flatMap((frame) => {
    const point = frame.points.find((item) => key(item.landmark) === wrist);
    return point ? [{ x: point.x, y: point.y, offsetMs: frame.offsetMs }] : [];
  });
  const travel = (points: Point[]) => points.slice(1).reduce((sum, point, i) => sum + Math.hypot(point.x - points[i].x, point.y - points[i].y), 0);
  const [left, right] = [trail("leftwrist"), trail("rightwrist")];
  return (travel(left) > travel(right) ? left : right).filter((point) => point.offsetMs <= untilMs).slice(-30);
}

function Line({ from, to, color, width }: { from: Point; to: Point; color: string; width: number }) {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  return <View style={{ position: "absolute", left: (from.x + to.x) / 2 - length / 2, top: (from.y + to.y) / 2 - width / 2,
    width: length, height: width, borderRadius: width / 2, backgroundColor: color,
    transform: [{ rotate: `${Math.atan2(to.y - from.y, to.x - from.x)}rad` }] }} />;
}

export function HudOverlay({ frames, frame, video, layers }: {
  frames: ClipHudFrame[]; frame: ClipHudFrame; video?: { width: number; height: number }; layers: readonly HudLayer[];
}) {
  const [box, setBox] = useState({ width: 0, height: 0 });
  const rect = videoRect(box, video);
  const place = (point: Point) => ({ x: rect.left + point.x * rect.width, y: rect.top + point.y * rect.height });
  const points = new Map(frame.points.map((point) => [key(point.landmark), place(point)]));
  const path = swingPath(frames, frame.offsetMs).map(place);

  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden
      testID="hud-overlay" onLayout={(event) => setBox(event.nativeEvent.layout)}
      style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}>
      {layers.includes("Swing path") && path.slice(1).map((point, index) =>
        <Line key={`path-${index}`} from={path[index]} to={point} color={colors.swingArc} width={3} />)}
      {layers.includes("Skeleton") && <>
        {bones.map(([a, b]) => {
          const from = points.get(a), to = points.get(b);
          return from && to ? <Line key={`${a}-${b}`} from={from} to={to} color={colors.trackingAccent} width={2} /> : null;
        })}
        {[...points].map(([name, point]) => <View key={name} style={{ position: "absolute", left: point.x - 3, top: point.y - 3,
          width: 6, height: 6, borderRadius: 3, backgroundColor: colors.trackingPrimary }} />)}
      </>}
      {layers.includes("Angles") && frame.angles.map((angle, index) => {
        const at = points.get(key(angle.joint));
        return at ? <View key={`angle-${index}`} style={{ position: "absolute", left: at.x + 6, top: at.y - 9, paddingHorizontal: 4,
          borderRadius: 4, borderWidth: 1, borderColor: colors.calloutBorder, backgroundColor: colors.calloutBg }}>
          <Text style={[mono, { fontSize: 11, color: colors.calloutText }]}>{Math.round(angle.degrees)}°</Text>
        </View> : null;
      })}
    </View>
  );
}
