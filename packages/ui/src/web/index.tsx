"use client";

import { createContext, forwardRef, useContext, useEffect, useId, useRef } from "react";
import type { CSSProperties, KeyboardEvent } from "react";
import { fonts, getTheme, maxWidth, minTouchTarget, motion, radii, spacing, toCssVariables } from "../tokens/index.js";
import type { Theme } from "../tokens/index.js";
import { iconPaths, iconSizes } from "../tokens/icons.js";
import { emblemPath, logoSizes } from "../logo.js";
import { alertColors, avatarInitials, avatarSizes, badgeColors, buttonColors, hudValue, leaderboardRowLabel, progressValue, selectionColors, typography } from "../styles.js";
import type {
  AlertProps, AvatarProps, BadgeProps, ButtonProps, ContentProps, EmptyStateProps, IconProps, InputProps, LogoProps, ModalProps,
  HudCalloutProps, LeaderboardRowProps, PillProps, ProgressProps, RatingBadgeProps, TabsProps, TextProps, ThemeProviderProps,
} from "../types.js";

export type * from "../types.js";
export { iconNames } from "../tokens/icons.js";

const ThemeContext = createContext<Theme>(getTheme("light"));
const ForegroundContext = createContext<string | undefined>(undefined);
const serifFont = toCssVariables("light")["--cs-font-serif"];

const motionStyles = `
@keyframes cs-fade-up { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
@keyframes cs-scale-in { from { opacity: 0; transform: scale(0.96); } to { opacity: 1; transform: scale(1); } }
:where([data-courtside-button], [data-courtside-card], [data-courtside-pill], [data-courtside-modal]) {
  transition: background-color ${motion.duration.fast}ms ${motion.easing.standard},
    color ${motion.duration.fast}ms ${motion.easing.standard}, border-color ${motion.duration.fast}ms ${motion.easing.standard},
    transform ${motion.duration.fast}ms ${motion.easing.standard};
}
:where(button[data-courtside-button], button[data-courtside-pill]):not(:disabled):active { transform: scale(0.98); }
:where([data-courtside-card]) { animation: cs-fade-up ${motion.duration.normal}ms ${motion.easing.emphasize}; }
:where([data-courtside-modal][open]) { animation: cs-scale-in ${motion.duration.normal}ms ${motion.easing.emphasize}; }
@media (prefers-reduced-motion: reduce) {
  :where([data-courtside-button], [data-courtside-card], [data-courtside-pill], [data-courtside-modal]) {
    animation: none;
    transition: none;
  }
  :where(button[data-courtside-button], button[data-courtside-pill]):not(:disabled):active { transform: none; }
}
`;

export function ThemeProvider({ mode, children }: ThemeProviderProps) {
  return (
    <ThemeContext.Provider value={getTheme(mode)}>
      <style>{":where([data-courtside-input])::placeholder { color: var(--cs-placeholder-color); opacity: 1; }"}</style>
      <style>{":where([data-courtside-leaderboard-row]):focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }"}</style>
      <style>{motionStyles}</style>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}

function textStyle(variant: NonNullable<TextProps["variant"]>): CSSProperties {
  const { fontFamily, lineHeight, letterSpacing, ...style } = typography(variant);
  return {
    ...style,
    lineHeight: `${lineHeight}px`,
    letterSpacing: letterSpacing === undefined ? undefined : `${letterSpacing}px`,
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
    <div data-courtside-card="" style={{ backgroundColor: theme.surface, color: theme.text, borderRadius: radii.card, padding: spacing.xl }}>
      {children}
    </div>
  );
}

export function Text({ variant = "body", children }: TextProps) {
  const theme = useTheme();
  const color = useContext(ForegroundContext) ?? theme.text;
  const Tag = variant === "hero" || variant === "display" ? "h1" : variant === "heading" ? "h2" : variant === "subheading" ? "h3" : "span";
  return <Tag style={{ ...textStyle(variant), color, margin: 0 }}>{children}</Tag>;
}

export function Logo({ variant = "full", size = "md", accessibilityLabel = "Courtside" }: LogoProps) {
  const theme = useTheme();
  const dimension = logoSizes[size];
  return (
    <span role="img" aria-label={accessibilityLabel} style={{
      display: "inline-flex", flexDirection: variant === "lockup" ? "row" : "column",
      alignItems: "center", gap: dimension / 8, verticalAlign: "middle",
    }}>
      {variant !== "wordmark" && (
        <svg aria-hidden="true" viewBox="0 8 87 84" width={dimension} height={dimension * 84 / 87}>
          <path d={emblemPath} fill={theme.primary} />
        </svg>
      )}
      {variant !== "emblem" && (
        <span aria-hidden="true" style={{
          color: theme === getTheme("dark") ? theme.text : theme.accent,
          fontFamily: serifFont,
          fontSize: dimension * (variant === "lockup" ? 0.6 : 0.72), fontWeight: "700", lineHeight: 1.05,
        }}>courtside</span>
      )}
    </span>
  );
}

export function Icon({ name, size = "md", color, strokeWidth = 1.5, accessibilityLabel }: IconProps) {
  const dimension = typeof size === "number" ? size : iconSizes[size];
  return (
    <svg
      viewBox="0 0 24 24" width={dimension} height={dimension} fill="none" stroke="currentColor"
      strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"
      role={accessibilityLabel ? "img" : undefined} aria-label={accessibilityLabel}
      aria-hidden={accessibilityLabel ? undefined : true}
      style={{ color, verticalAlign: "middle", flexShrink: 0 }}
    >
      <path d={iconPaths[name]} />
    </svg>
  );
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
      data-courtside-button=""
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

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({
  label, name, placeholder, helperText, error, required, disabled, type = "text", autoComplete, value, defaultValue, onChangeText,
}, ref) {
  const theme = useTheme();
  const id = useId();
  const description = [helperText && `${id}-help`, error && `${id}-error`].filter(Boolean).join(" ");
  return (
    <div style={{ display: "grid", gap: spacing.xs, color: theme.text }}>
      <label htmlFor={id} style={textStyle("label")}>{label}{required && <span aria-hidden="true"> *</span>}</label>
      <input
        ref={ref}
        id={id}
        name={name}
        data-courtside-input=""
        type={type}
        autoComplete={autoComplete}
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
});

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

const touchTarget = { minHeight: minTouchTarget, minWidth: minTouchTarget };

export function Pill({ children, selected = false, disabled = false, onPress, accessibilityLabel }: PillProps) {
  const theme = useTheme();
  const colors = selectionColors(theme, selected);
  const style: CSSProperties = {
    ...textStyle("label"), ...colors, borderStyle: "solid", borderWidth: 1, borderRadius: radii.pill,
    display: "inline-flex", alignItems: "center", justifyContent: "center", gap: spacing.xs, outlineColor: theme.text,
    padding: `${spacing.xs}px ${spacing.md}px`, opacity: disabled ? 0.65 : 1,
  };
  const content = <>
    {selected && <span aria-hidden="true">✓</span>}
    <ForegroundContext.Provider value={colors.color}>{children}</ForegroundContext.Provider>
  </>;
  return onPress ? (
    <button
      data-courtside-pill=""
      type="button" aria-label={accessibilityLabel} aria-pressed={selected} disabled={disabled} onClick={onPress}
      style={{ ...style, ...touchTarget, cursor: disabled ? "default" : "pointer" }}
    >{content}</button>
  ) : (
    <span data-courtside-pill="" role={accessibilityLabel ? "group" : undefined} aria-label={accessibilityLabel} style={style}>{content}</span>
  );
}

export function Tabs({ items, value, onChange, accessibilityLabel, idPrefix }: TabsProps) {
  const theme = useTheme();
  const generatedId = useId();
  const prefix = idPrefix ?? generatedId;
  const selectedIndex = items.findIndex(({ id }) => id === value);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = (index - 1 + items.length) % items.length; break;
      case "ArrowRight": next = (index + 1) % items.length; break;
      case "Home": next = 0; break;
      case "End": next = items.length - 1; break;
      default: return;
    }
    event.preventDefault();
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
    if (items[next].id !== value) onChange(items[next].id);
  }

  return (
    <div role="tablist" aria-label={accessibilityLabel} style={{ display: "flex", flexWrap: "wrap", gap: spacing.sm }}>
      {items.map(({ id, label, badge, panelId }, index) => {
        const selected = index === selectedIndex;
        return (
          <button
            key={id} type="button" role="tab" aria-selected={selected}
            id={`${prefix}-tab-${id}`} aria-controls={panelId ?? `${prefix}-panel-${id}`}
            aria-label={badge ? `${label} ${badge}` : undefined}
            tabIndex={index === Math.max(0, selectedIndex) ? 0 : -1}
            onClick={() => onChange(id)} onKeyDown={(event) => navigate(event, index)}
            style={{
              ...textStyle("label"), ...selectionColors(theme, selected), ...touchTarget,
              display: "inline-flex", alignItems: "center", justifyContent: "center", gap: spacing.sm,
              padding: `0 ${spacing.md}px`, borderStyle: "solid", borderWidth: 1,
              borderRadius: radii.control, outlineColor: theme.text, cursor: "pointer",
            }}
          >
            <span style={selected ? { fontWeight: 700, textDecoration: "underline" } : undefined}>{label}</span>
            {badge && <span style={textStyle("caption")}>{badge}</span>}
          </button>
        );
      })}
    </div>
  );
}

function Overlay({ open, onClose, title, children, closeLabel = "Close", sheet }: ModalProps & { sheet?: boolean }) {
  const theme = useTheme();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.showModal();
    return () => {
      if (element.open) element.close();
      if (opener?.isConnected) opener.focus();
    };
  }, [open]);

  if (!open) return null;
  return (
    <dialog
      ref={dialog} role="dialog" aria-modal="true" aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      data-courtside-dialog=""
      data-courtside-modal=""
      style={{
        boxSizing: "border-box", width: sheet ? "100%" : `calc(100% - ${spacing.xl * 2}px)`,
        maxWidth: maxWidth.content, maxHeight: `calc(100dvh - ${spacing.xl}px)`,
        backgroundColor: theme.surface, color: theme.text, border: `1px solid ${theme.border}`,
        borderRadius: sheet ? `${radii.card}px ${radii.card}px 0 0` : radii.card,
        inset: sheet ? "auto 0 0" : undefined, padding: spacing.xl,
      }}
    >
      <style>{":where([data-courtside-dialog])::backdrop { background: rgba(0, 0, 0, 0.55); }"}</style>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: spacing.md, marginBottom: spacing.md }}>
        <h2 id={titleId} style={{ ...textStyle("subheading"), margin: 0 }}>{title}</h2>
        <button
          type="button" aria-label={closeLabel} onClick={onClose}
          style={{
            ...textStyle("subheading"), ...touchTarget, flexShrink: 0, color: theme.text, backgroundColor: theme.surface,
            border: `1px solid ${theme.border}`, borderRadius: radii.control, outlineColor: theme.text, cursor: "pointer",
          }}
        >×</button>
      </div>
      {children}
    </dialog>
  );
}

export function Modal(props: ModalProps) {
  return <Overlay {...props} />;
}

export function Sheet(props: ModalProps) {
  return <Overlay {...props} sheet />;
}

export function Avatar({ name, src, size = "md", accessibilityLabel }: AvatarProps) {
  const theme = useTheme();
  const label = accessibilityLabel ?? name;
  const dimension = avatarSizes[size];
  const style = { width: dimension, height: dimension, borderRadius: radii.pill };
  if (src) return <img src={src} alt={label} style={{ ...style, display: "block", objectFit: "cover" }} />;
  return (
    <span role="img" aria-label={label} style={{
      ...textStyle("label"), ...style, backgroundColor: theme.accent, color: theme.onAccent,
      display: "inline-flex", alignItems: "center", justifyContent: "center",
    }}>{avatarInitials(name)}</span>
  );
}

export function EmptyState({ title, description, actionLabel, onAction, icon }: EmptyStateProps) {
  const theme = useTheme();
  return (
    <div style={{
      maxWidth: maxWidth.content, marginInline: "auto", textAlign: "center", display: "grid",
      justifyItems: "center", gap: spacing.sm,
    }}>
      {icon != null && <div aria-hidden="true">{icon}</div>}
      <Text variant="subheading">{title}</Text>
      {description && <p style={{ ...textStyle("body"), color: theme.textSecondary, margin: 0 }}>{description}</p>}
      {actionLabel && onAction && <Button onPress={onAction}>{actionLabel}</Button>}
    </div>
  );
}

export function RatingBadge({ rating, label = "Elo", tier, provisional, accessibilityLabel }: RatingBadgeProps) {
  const theme = useTheme();
  return (
    <span role="group" aria-label={accessibilityLabel} style={{
      display: "inline-flex", gap: spacing.sm, alignItems: "baseline", flexWrap: "wrap",
      backgroundColor: theme.surface, padding: `${spacing.xs}px ${spacing.md}px`, borderRadius: radii.pill,
    }}>
      <span style={{ ...textStyle("label"), color: theme.textSecondary }}>{label}</span>
      <span style={{ ...textStyle("metric"), color: theme.text }}>{rating}</span>
      {tier && <span style={{ ...textStyle("caption"), color: theme.textSecondary }}>{tier}</span>}
      {provisional && <span style={{ ...textStyle("caption"), color: theme.textSecondary }}>Provisional</span>}
    </span>
  );
}

export function Progress({ label, value }: ProgressProps) {
  const theme = useTheme();
  const percent = progressValue(value);
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={percent} aria-valuetext={percent === undefined ? "In progress" : undefined}
      style={{ display: "grid", gap: spacing.xs }}>
      <span aria-hidden="true"><Text variant="label">{label} · {percent === undefined ? "In progress" : `${percent}%`}</Text></span>
      <span aria-hidden="true" style={{
        display: "block", height: spacing.sm, backgroundColor: theme.hud.scrubberTrack, border: `1px solid ${theme.border}`,
        borderRadius: radii.pill, overflow: "hidden",
      }}>
        {percent !== undefined && <span style={{ display: "block", height: "100%", width: `${percent}%`, backgroundColor: theme.hud.scrubberFill }} />}
      </span>
    </div>
  );
}

export function HudCallout({ label, value, unit, status }: HudCalloutProps) {
  const { hud } = useTheme();
  const reading = hudValue(value);
  return (
    <span style={{
      display: "inline-flex", alignItems: "baseline", flexWrap: "wrap", gap: spacing.xs, maxWidth: "100%",
      padding: `${spacing.xs}px ${spacing.sm}px`, boxSizing: "border-box", overflowWrap: "anywhere",
      backgroundColor: hud.calloutBg, color: hud.calloutText, border: `1px solid ${hud.calloutBorder}`, borderRadius: radii.control,
    }}>
      <span style={textStyle("label")}>{label}</span>
      {reading === undefined
        ? <span style={textStyle("caption")}>{status ?? "Not measured"}</span>
        : <><span style={textStyle("metric")}>{reading}{unit && ` ${unit}`}</span>
          {status && <span style={textStyle("caption")}>{status}</span>}</>}
    </span>
  );
}

export function LeaderboardRow({ rank, name, avatarSrc, metric, delta, badge, isCurrentUser, onPress }: LeaderboardRowProps) {
  const theme = useTheme();
  const style: CSSProperties = {
    display: "flex", alignItems: "center", flexWrap: "wrap", gap: spacing.sm, width: "100%",
    boxSizing: "border-box", minHeight: minTouchTarget, minWidth: minTouchTarget, padding: spacing.sm, textAlign: "start",
    border: `1px solid ${isCurrentUser ? theme.primary : theme.border}`, borderRadius: radii.control,
    backgroundColor: isCurrentUser ? theme.surface : theme.background, color: theme.text,
  };
  const content = <>
    <Text variant="label">#{rank}</Text>
    <span aria-hidden="true"><Avatar name={name} src={avatarSrc} size="sm" /></span>
    <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
      <Text variant="label">{name}{isCurrentUser && " (You)"}</Text>
    </span>
    <Text variant="metric">{metric}</Text>
    {delta && <Text variant="caption">{delta}</Text>}
    {badge && <Badge variant="neutral">{badge}</Badge>}
  </>;
  return onPress
    ? <button type="button" data-courtside-leaderboard-row="" onClick={onPress} aria-label={leaderboardRowLabel({ rank, name, isCurrentUser, metric, delta, badge })}
      style={{ ...style, cursor: "pointer" }}>{content}</button>
    : <div style={style}>{content}</div>;
}
