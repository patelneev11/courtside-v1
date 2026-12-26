import { fonts, typeScale } from "./tokens/index.js";
import type { Theme } from "./tokens/index.js";
import type { AlertProps, BadgeProps, ButtonProps, TextProps } from "./types.js";

export function typography(variant: NonNullable<TextProps["variant"]>) {
  return { ...typeScale[variant], fontFamily: fonts[variant === "metric" ? "mono" : "sans"] };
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
