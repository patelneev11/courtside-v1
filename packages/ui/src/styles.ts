import { fonts, typeScale } from "./tokens/index.js";
import type { Theme } from "./tokens/index.js";
import type { AlertProps, BadgeProps, ButtonProps, HudCalloutProps, LeaderboardRowProps, TextProps } from "./types.js";

export function typography(variant: NonNullable<TextProps["variant"]>) {
  const scale = typeScale[variant];
  return {
    ...scale,
    letterSpacing: "letterSpacing" in scale ? scale.letterSpacing : undefined,
    fontFamily: fonts[variant === "metric" ? "mono" : "sans"],
  };
}

export function buttonColors(theme: Theme, variant: ButtonProps["variant"]) {
  if (variant === "secondary") return { backgroundColor: theme.accent, color: theme.onAccent };
  if (variant === "ghost") return { backgroundColor: "transparent", color: theme.text };
  return { backgroundColor: theme.primary, color: theme.onPrimary };
}

export function badgeColors(theme: Theme, variant: BadgeProps["variant"]) {
  if (variant === "neutral") return { backgroundColor: theme.background, color: theme.textSecondary };
  return buttonColors(theme, variant === "accent" ? "secondary" : "primary");
}

export function alertColors(theme: Theme, variant: AlertProps["variant"]) {
  if (variant === "success") {
    return { backgroundColor: theme.accent, color: theme.onAccent, borderColor: theme.onAccent };
  }
  const borderColor = variant === "error" ? theme.error : variant === "warning" ? theme.primary : theme.border;
  return { backgroundColor: theme.surface, color: theme.text, borderColor };
}

export function selectionColors(theme: Theme, selected: boolean) {
  return selected
    ? { backgroundColor: theme.primary, color: theme.onPrimary, borderColor: theme.primary }
    : { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border };
}

export const avatarSizes = { sm: 32, md: 44, lg: 64 } as const;

export function progressValue(value?: number) {
  return value === undefined || !Number.isFinite(value) ? undefined : Math.min(100, Math.max(0, value));
}

export function hudValue(value: HudCalloutProps["value"]) {
  return typeof value === "number" && !Number.isFinite(value) ? undefined : value;
}

export function leaderboardRowLabel({ rank, name, isCurrentUser, metric, delta, badge }: LeaderboardRowProps) {
  return [`Rank ${rank}`, isCurrentUser ? `${name} (You)` : name, metric, delta, badge].filter((item) => item != null).join(", ");
}

export function avatarInitials(name: string) {
  return Array.from(name.trim().split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0]).join("").toUpperCase())
    .slice(0, 2).join("");
}
