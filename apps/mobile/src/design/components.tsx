// Same props as the pending @courtside/ui Progress, HudCallout and LeaderboardRow.
import { Text as NativeText, View } from "react-native";
import { Avatar, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, radii, spacing } from "@courtside/ui/tokens";
import { inter, mono } from "./brand";
import { hud } from "./tokens";

export function Progress({ label, value }: { label: string; value: number }) {
  const theme = useTheme();
  const percent = Math.round(Math.min(100, Math.max(0, value)));
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} aria-valuenow={percent}
      accessibilityValue={{ min: 0, max: 100, now: percent }} style={{ gap: spacing.xs }}>
      <Text variant="label">{label}</Text>
      <View style={{ height: spacing.sm, backgroundColor: theme.surface, borderColor: theme.border, borderWidth: 1,
        borderRadius: radii.pill, overflow: "hidden" }}>
        <View style={{ flex: 1, width: `${percent}%`, backgroundColor: theme.primary }} />
      </View>
    </View>
  );
}

export function HudCallout({ label, value, unit }: { label: string; value?: number | string; unit?: string }) {
  const colors = hud.night;
  return (
    <View accessible style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", gap: spacing.xs,
      paddingVertical: spacing.xs, paddingHorizontal: spacing.sm, backgroundColor: colors.calloutBg,
      borderColor: colors.calloutBorder, borderWidth: 1, borderRadius: radii.control }}>
      <NativeText style={[inter(600), { color: colors.calloutText, fontSize: 13 }]}>{label}</NativeText>
      {value === undefined
        ? <NativeText style={[inter(), { color: colors.calloutText, fontSize: 12 }]}>Not measured</NativeText>
        : <NativeText style={[mono, { color: colors.calloutText, fontSize: 15 }]}>{value}{unit ? ` ${unit}` : ""}</NativeText>}
    </View>
  );
}

export function LeaderboardRow({ rank, name, metric, isCurrentUser }: {
  rank: number; name: string; metric: number | string; isCurrentUser?: boolean;
}) {
  const theme = useTheme();
  return (
    <View accessible accessibilityLabel={`Rank ${rank}, ${name}${isCurrentUser ? " (you)" : ""}, ${metric}`}
      style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm, minHeight: minTouchTarget, padding: spacing.sm,
        borderWidth: 1, borderRadius: radii.control, borderColor: isCurrentUser ? theme.primary : theme.border }}>
      <Text variant="label">#{rank}</Text>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden><Avatar name={name} size="sm" /></View>
      <View style={{ flex: 1 }}><Text variant="label">{name}{isCurrentUser ? " (You)" : ""}</Text></View>
      <Text variant="metric">{metric}</Text>
    </View>
  );
}
