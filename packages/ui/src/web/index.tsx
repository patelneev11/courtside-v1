"use client";

import { createContext, useContext, useId } from "react";
import type { CSSProperties } from "react";
import { fonts, getTheme, minTouchTarget, radii, spacing } from "../tokens/index.js";
import type { Theme } from "../tokens/index.js";
import { alertColors, badgeColors, buttonColors, typography } from "../styles.js";
import type { AlertProps, BadgeProps, ButtonProps, ContentProps, InputProps, TextProps, ThemeProviderProps } from "../types.js";

export type * from "../types.js";

const ThemeContext = createContext<Theme>(getTheme("light"));
const ForegroundContext = createContext<string | undefined>(undefined);

export function ThemeProvider({ mode, children }: ThemeProviderProps) {
  return (
    <ThemeContext.Provider value={getTheme(mode)}>
      <style>{":where([data-courtside-input])::placeholder { color: var(--cs-placeholder-color); opacity: 1; }"}</style>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}

function textStyle(variant: NonNullable<TextProps["variant"]>): CSSProperties {
  const { fontFamily, lineHeight, ...style } = typography(variant);
  return {
    ...style,
    lineHeight: `${lineHeight}px`,
    fontFamily: fontFamily.map((family) => family.includes(" ") ? `"${family}"` : family).join(", "),
  };
}

export function ScreenContainer({ children }: ContentProps) {
  const theme = useTheme();
  return (
    <main style={{
      backgroundColor: theme.background, color: theme.text, fontFamily: fonts.sans.join(", "),
      boxSizing: "border-box", minHeight: "100dvh", padding: spacing.xl,
    }}>
      {children}
    </main>
  );
}

export function Card({ children }: ContentProps) {
  const theme = useTheme();
  return (
    <div style={{ backgroundColor: theme.surface, color: theme.text, borderRadius: radii.card, padding: spacing.xl }}>
      {children}
    </div>
  );
}

export function Text({ variant = "body", children }: TextProps) {
  const theme = useTheme();
  const color = useContext(ForegroundContext) ?? theme.text;
  const Tag = variant === "display" ? "h1" : variant === "heading" ? "h2" : variant === "subheading" ? "h3" : "span";
  return <Tag style={{ ...textStyle(variant), color, margin: 0 }}>{children}</Tag>;
}

export type WebButtonProps = ButtonProps & {
  type?: "button" | "submit" | "reset";
  "aria-label"?: string;
};

export function Button({
  variant = "primary", size = "md", loading = false, disabled = false, type = "button",
  accessibilityLabel, "aria-label": ariaLabel, onPress, children,
}: WebButtonProps) {
  const theme = useTheme();
  const colors = buttonColors(theme, variant);
  return (
    <button
      type={type}
      onClick={onPress}
      disabled={disabled || loading}
      aria-label={accessibilityLabel ?? ariaLabel}
      aria-busy={loading || undefined}
      style={{
        ...textStyle("label"), ...colors,
        minHeight: size === "lg" ? minTouchTarget + spacing.sm : minTouchTarget,
        minWidth: minTouchTarget, padding: `${spacing.sm}px ${spacing.lg}px`,
        border: `1px solid ${variant === "secondary" ? theme.border : "transparent"}`,
        borderRadius: radii.control, outlineColor: theme.text,
        opacity: disabled ? 0.65 : 1, cursor: disabled || loading ? "default" : "pointer",
      }}
    >
      <ForegroundContext.Provider value={colors.color}>{children}</ForegroundContext.Provider>
      {loading && "…"}
    </button>
  );
}

export function Input({
  label, name, placeholder, helperText, error, required, disabled, type = "text", value, defaultValue, onChangeText,
}: InputProps) {
  const theme = useTheme();
  const id = useId();
  const description = [helperText && `${id}-help`, error && `${id}-error`].filter(Boolean).join(" ");
  return (
    <div style={{ display: "grid", gap: spacing.xs, color: theme.text }}>
      <label htmlFor={id} style={textStyle("label")}>{label}{required && <span aria-hidden="true"> *</span>}</label>
      <input
        id={id}
        name={name}
        data-courtside-input=""
        type={type}
        placeholder={placeholder}
        required={required}
        disabled={disabled}
        value={value}
        defaultValue={defaultValue}
        onChange={onChangeText ? (event) => onChangeText(event.currentTarget.value) : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={description || undefined}
        style={{
          ...textStyle("body"), backgroundColor: theme.background, color: theme.text, colorScheme: theme === getTheme("dark") ? "dark" : "light",
          minHeight: minTouchTarget, minWidth: minTouchTarget, boxSizing: "border-box", padding: `${spacing.sm}px ${spacing.md}px`,
          border: `1px solid ${error ? theme.error : theme.border}`, borderRadius: radii.control,
          outlineColor: theme.text, opacity: disabled ? 0.65 : 1, "--cs-placeholder-color": theme.textSecondary,
        } as CSSProperties}
      />
      {helperText && <span id={`${id}-help`} style={{ ...textStyle("caption"), color: theme.textSecondary }}>{helperText}</span>}
      {error && <span id={`${id}-error`} role="alert" style={{ ...textStyle("caption"), color: theme.error }}>{error}</span>}
    </div>
  );
}

export function Badge({ variant = "neutral", children }: BadgeProps) {
  const theme = useTheme();
  const colors = badgeColors(theme, variant);
  return (
    <span style={{
      ...textStyle("label"), ...colors, display: "inline-block",
      borderRadius: radii.pill, padding: `${spacing.xs}px ${spacing.md}px`,
    }}>
      <ForegroundContext.Provider value={colors.color}>{children}</ForegroundContext.Provider>
    </span>
  );
}

export function Alert({ variant = "info", accessibilityLabel, children }: AlertProps) {
  const theme = useTheme();
  const { borderColor, ...colors } = alertColors(theme, variant);
  return (
    <div role={variant === "error" || variant === "warning" ? "alert" : "status"} aria-label={accessibilityLabel} style={{
      ...textStyle("body"), ...colors, borderInlineStart: `3px solid ${borderColor}`,
      borderRadius: radii.control, padding: spacing.md,
    }}>
      <ForegroundContext.Provider value={colors.color}>{children}</ForegroundContext.Provider>
    </div>
  );
}
