import { createElement, useEffect, useState } from "react";
import { Platform, Pressable, View, type AccessibilityActionEvent, type GestureResponderEvent } from "react-native";
import { Button, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, radii, spacing } from "@courtside/ui/tokens";
import type { ClipHud, ClipHudFrame } from "../api/ai-coach";
import { clipSeconds, jointName, nearestFrame, phaseNames, silhouette } from "./clip-hud";

const figure = { width: 240, height: 320 };

function Figure({ frame }: { frame: ClipHudFrame }) {
  const theme = useTheme();
  const shape = silhouette(frame, figure.width, figure.height);
  if (!shape) return <Text>Pose outline: Not measured</Text>;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel="Filled athletic silhouette of your pose at this frame"
      style={{ ...figure, alignSelf: "center", overflow: "hidden", borderWidth: 1, borderColor: theme.border, borderRadius: radii.control }}>
      {shape.body.map(({ from, to, width }, index) => {
        const length = Math.hypot(to.x - from.x, to.y - from.y) + width;
        return <View key={index} style={{
          position: "absolute", width: length, height: width, borderRadius: width / 2, backgroundColor: theme.text,
          left: (from.x + to.x) / 2 - length / 2, top: (from.y + to.y) / 2 - width / 2,
          transform: [{ rotate: `${Math.atan2(to.y - from.y, to.x - from.x)}rad` }],
        }} />;
      })}
      <View style={{
        position: "absolute", width: shape.head.size, height: shape.head.size, borderRadius: shape.head.size / 2,
        left: shape.head.x - shape.head.size / 2, top: shape.head.y - shape.head.size / 2, backgroundColor: theme.text,
      }} />
    </View>
  );
}

function Scrubber({ index, count, valueText, onChange }: {
  index: number; count: number; valueText: string; onChange: (index: number) => void;
}) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  if (Platform.OS === "web") {
    return createElement("input", {
      type: "range", min: 0, max: count - 1, step: 1, value: index, "aria-label": "Frame position", "aria-valuetext": valueText,
      onChange: (event: { target: { value: string } }) => onChange(Number(event.target.value)),
      style: { width: "100%", height: minTouchTarget, margin: 0, accentColor: theme.primary },
    });
  }
  const move = (next: number) => onChange(Math.min(count - 1, Math.max(0, next)));
  return (
    <Pressable accessible accessibilityRole="adjustable" accessibilityLabel="Frame position" accessibilityValue={{ text: valueText }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event: AccessibilityActionEvent) => move(index + (event.nativeEvent.actionName === "increment" ? 1 : -1))}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      onPress={(event: GestureResponderEvent) => { if (width) move(Math.round(event.nativeEvent.locationX / width * (count - 1))); }}
      style={{ height: minTouchTarget, justifyContent: "center" }}>
      <View pointerEvents="none" style={{ height: spacing.sm, borderRadius: radii.pill, borderWidth: 1, borderColor: theme.border }}>
        <View style={{ height: "100%", width: `${count > 1 ? index / (count - 1) * 100 : 100}%`, backgroundColor: theme.primary }} />
      </View>
    </Pressable>
  );
}

function Reading({ label, value }: { label: string; value: string | null }) {
  return (
    <View>
      <Text variant="label">{label}</Text>
      <Text variant={value === null ? "body" : "metric"}>{value ?? "Not measured"}</Text>
    </View>
  );
}

export function ClipHudView({ hud, onSeek, playbackMs }: { hud: ClipHud; onSeek?: (offsetMs: number) => void; playbackMs?: number }) {
  const theme = useTheme();
  const [position, setPosition] = useState(0);
  const { frames, markers } = hud;
  useEffect(() => {
    if (playbackMs !== undefined && frames.length) setPosition(nearestFrame(frames, playbackMs));
    // Follows the video only; `frames` is rebuilt on every render.
  }, [playbackMs]);
  if (!frames.length) return <Text>No movement details for this clip.</Text>;
  const index = Math.min(position, frames.length - 1);
  const frame = frames[index];
  const phase = [...markers].reverse().find((marker) => marker.offsetMs <= frame.offsetMs);
  const valueText = `Frame ${index + 1} of ${frames.length}, ${clipSeconds(frame.offsetMs)}`;

  function show(next: number, seekMs = frames[next].offsetMs) {
    setPosition(next);
    onSeek?.(seekMs);
  }

  return (
    <View style={{ gap: spacing.md }}>
      <Text variant="heading">Movement details</Text>
      <Figure frame={frame} />
      <View style={{ backgroundColor: theme.surface, borderRadius: radii.control, padding: spacing.md }}>
        <Text>{valueText}</Text>
        <Text variant="label">{phase ? `Phase: ${phaseNames[phase.phase]}` : "Phase: Not measured"}</Text>
      </View>
      <Scrubber index={index} count={frames.length} valueText={valueText} onChange={show} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
        <Button variant="secondary" disabled={index === 0} onPress={() => show(index - 1)}>Previous frame</Button>
        <Button variant="secondary" disabled={index === frames.length - 1} onPress={() => show(index + 1)}>Next frame</Button>
      </View>
      {!!markers.length && <View style={{ gap: spacing.sm }}>
        <Text variant="label">Stroke markers</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
          {markers.map((marker, order) => (
            <Button key={`${marker.phase}-${order}`} variant="secondary" onPress={() => show(nearestFrame(frames, marker.offsetMs), marker.offsetMs)}>
              {`${phaseNames[marker.phase]} at ${clipSeconds(marker.offsetMs)}`}
            </Button>
          ))}
        </View>
      </View>}
      <View style={{ gap: spacing.sm }}>
        <Reading label="Racket head speed (estimate)"
          value={frame.racketHeadSpeedMps === null ? null : `${frame.racketHeadSpeedMps.toFixed(1)} m/s`} />
        {frame.angles.length
          ? frame.angles.map((angle, order) => <Reading key={order} label={jointName(angle.joint)} value={`${Math.round(angle.degrees)}°`} />)
          : <Reading label="Joint angles" value={null} />}
      </View>
    </View>
  );
}
