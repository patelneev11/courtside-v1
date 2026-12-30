import type { ReactNode } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { useTheme } from "@courtside/ui/native";
import { getTheme, minTouchTarget, radii, spacing } from "@courtside/ui/tokens";
import { inter } from "./brand";
import { useReducedTransparency, Widget } from "./motion";
import { glass } from "./tokens";

export const isDark = (background: string) => background === getTheme("dark").background;

/** Native has no verified blur, and reduced transparency asks for none, so both get the opaque surface. */
function useGlass(): ViewStyle {
  const theme = useTheme();
  const reduced = useReducedTransparency();
  const night = isDark(theme.background);
  const tokens = night ? glass.night : glass.day;
  const blur = `blur(${tokens.backdropBlur}px)`;
  return {
    borderWidth: 1,
    borderColor: tokens.border,
    ...(Platform.OS === "web" && !reduced
      ? { backgroundColor: tokens.surface, backdropFilter: blur, WebkitBackdropFilter: blur }
      : { backgroundColor: tokens.opaqueSurface }),
  } as ViewStyle;
}

export function useGlassBar(): ViewStyle {
  const panel = useGlass();
  const night = isDark(useTheme().background);
  return { ...panel, borderTopColor: (night ? glass.night : glass.day).highlight };
}

/** Night cards are translucent glass; Day cards stay solid. */
export function useCardStyle(): ViewStyle {
  const theme = useTheme();
  const panel = useGlass();
  return { ...(isDark(theme.background) ? panel : { backgroundColor: theme.surface, borderWidth: 1, borderColor: glass.day.border }),
    borderRadius: radii.card };
}

export function Card({ children }: { children: ReactNode }) {
  const highlight = useTheme().primary;
  return <Widget highlight={highlight} style={[useCardStyle(), { padding: spacing.xl }]}>{children}</Widget>;
}

export function Segmented<T extends string>({ label, options, value, onChange }: {
  label: string; options: readonly T[]; value: T; onChange: (value: T) => void;
}) {
  const card = useCardStyle();
  const theme = useTheme();
  return (
    <View accessibilityRole="tablist" accessibilityLabel={label}
      style={[card, { flexDirection: "row", borderRadius: radii.pill, padding: spacing.xs, gap: spacing.xs }]}>
      {options.map((option) => {
        const selected = option === value;
        return (
          <Pressable key={option} accessibilityRole="tab" accessibilityState={{ selected }} aria-selected={selected}
            onPress={() => onChange(option)}
            style={{ flex: 1, minHeight: minTouchTarget, borderRadius: radii.pill, alignItems: "center", justifyContent: "center",
              backgroundColor: selected ? theme.text : "transparent" }}>
            <Text numberOfLines={1} style={[inter(700), { fontSize: 13, color: selected ? theme.background : theme.text }]}>{option}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}
