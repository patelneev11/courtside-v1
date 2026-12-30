import { Children, createContext, forwardRef, isValidElement, useContext, useEffect, useRef } from "react";
import type { ComponentProps, ComponentRef, ReactNode, RefObject } from "react";
import {
  AccessibilityInfo, ActivityIndicator, findNodeHandle, Image, Modal as NativeModal, Platform, Pressable, Text as NativeText,
  TextInput, View,
} from "react-native";
import { fonts, getTheme, maxWidth, minTouchTarget, radii, spacing } from "../tokens/index.js";
import type { Theme } from "../tokens/index.js";
import { iconNames, iconPaths, iconSizes } from "../tokens/icons.js";
import { logoSizes } from "../logo.js";
import { alertColors, avatarInitials, avatarSizes, badgeColors, buttonColors, hudValue, leaderboardRowLabel, progressValue, selectionColors, typography } from "../styles.js";
import type {
  AlertProps, AvatarProps, BadgeProps, ButtonProps, ContentProps, EmptyStateProps, IconProps, InputProps, LogoProps, ModalProps,
  HudCalloutProps, LeaderboardRowProps, PillProps, ProgressProps, RatingBadgeProps, TabsProps, TextProps, ThemeProviderProps,
} from "../types.js";
import { emblemImage } from "./emblem-image.js";
import { iconStrokes } from "./icon-strokes.js";

export type * from "../types.js";
export { iconNames };

const ThemeContext = createContext<Theme>(getTheme("light"));
const ForegroundContext = createContext<string | undefined>(undefined);

export function ThemeProvider({ mode, children }: ThemeProviderProps) {
  return <ThemeContext.Provider value={getTheme(mode)}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  return useContext(ThemeContext);
}

function textStyle(variant: NonNullable<TextProps["variant"]>) {
  const { fontFamily, ...style } = typography(variant);
  return { ...style, fontFamily: fontFamily[0] };
}

function useVoiceOverAnnouncement(message?: string) {
  const previousMessage = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (Platform.OS === "ios" && message && message !== previousMessage.current) {
      if (AccessibilityInfo.announceForAccessibilityWithOptions) {
        AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });
      } else {
        AccessibilityInfo.announceForAccessibility(message);
      }
    }
    previousMessage.current = message;
  }, [message]);
}

function alertMessage(children: ReactNode): string {
  return Children.toArray(children).map((child) => {
    if (typeof child === "string" || typeof child === "number") return String(child).trim();
    if (!isValidElement<Pick<AlertProps, "children" | "accessibilityLabel">>(child)) return "";
    const { accessibilityLabel, children: nestedChildren } = child.props;
    const label = typeof accessibilityLabel === "string" ? accessibilityLabel.trim() : "";
    return label || alertMessage(nestedChildren);
  }).filter(Boolean).join(" ");
}

export function ScreenContainer({ children }: ContentProps) {
  const theme = useTheme();
  return <View style={{ flex: 1, backgroundColor: theme.background, padding: spacing.xl }}>{children}</View>;
}

export function Card({ children }: ContentProps) {
  const theme = useTheme();
  return (
    <View style={{ backgroundColor: theme.surface, borderRadius: radii.card, padding: spacing.xl }}>
      {children}
    </View>
  );
}

export function Text({ variant = "body", children }: TextProps) {
  const theme = useTheme();
  const color = useContext(ForegroundContext) ?? theme.text;
  const heading = variant === "hero" || variant === "display" || variant === "heading" || variant === "subheading";
  return (
    <NativeText accessibilityRole={heading ? "header" : undefined} style={{ ...textStyle(variant), color }}>
      {children}
    </NativeText>
  );
}

export function Logo({ variant = "full", size = "md", accessibilityLabel = "Courtside" }: LogoProps) {
  const theme = useTheme();
  const dimension = logoSizes[size];
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={accessibilityLabel} style={{
      alignSelf: "flex-start", flexDirection: variant === "lockup" ? "row" : "column",
      alignItems: "center", gap: dimension / 8,
    }}>
      {variant !== "wordmark" && (
        <Image accessible={false} source={{ uri: emblemImage }} style={{
          width: dimension, height: dimension * 84 / 87, tintColor: theme.primary,
        }} />
      )}
      {variant !== "emblem" && (
        <NativeText accessible={false} style={{
          color: theme === getTheme("dark") ? theme.text : theme.accent,
          fontFamily: Platform.OS === "android" ? "serif" : fonts.serif[0],
          fontSize: dimension * (variant === "lockup" ? 0.6 : 0.72), fontWeight: "700",
        }}>courtside</NativeText>
      )}
    </View>
  );
}

const nativeIconStrokes = Object.fromEntries(iconNames.map((name) => [name, iconStrokes(iconPaths[name])]));

export function Icon({ name, size = "md", color, strokeWidth = 1.5, accessibilityLabel }: IconProps) {
  const theme = useTheme();
  const foreground = useContext(ForegroundContext);
  const dimension = typeof size === "number" ? size : iconSizes[size];
  const scale = dimension / 24;
  const stroke = strokeWidth * scale;
  return (
    <View accessible={!!accessibilityLabel} accessibilityRole={accessibilityLabel ? "image" : undefined}
      accessibilityLabel={accessibilityLabel} style={{ width: dimension, height: dimension, overflow: "hidden" }}>
      {nativeIconStrokes[name].map(([[x1, y1], [x2, y2]], index) => {
        const width = Math.hypot(x2 - x1, y2 - y1) * scale + stroke;
        return (
          <View key={index} style={{
            position: "absolute", left: (x1 + x2) / 2 * scale - width / 2,
            top: (y1 + y2) / 2 * scale - stroke / 2,
            width, height: stroke, borderRadius: stroke / 2,
            backgroundColor: color ?? foreground ?? theme.text,
            transform: [{ rotate: `${Math.atan2(y2 - y1, x2 - x1)}rad` }],
          }} />
        );
      })}
    </View>
  );
}

export function Button({
  variant = "primary", size = "md", loading = false, disabled = false, accessibilityLabel, onPress, children,
}: ButtonProps) {
  const theme = useTheme();
  const { color, backgroundColor } = buttonColors(theme, variant);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: disabled || loading, busy: loading }}
      disabled={disabled || loading}
      onPress={onPress}
      style={({ pressed }) => ({
        backgroundColor, minHeight: size === "lg" ? minTouchTarget + spacing.sm : minTouchTarget,
        minWidth: minTouchTarget, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm,
        borderRadius: radii.control, borderWidth: 1,
        borderColor: pressed ? theme.text : variant === "secondary" ? theme.border : "transparent",
        flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.sm,
        opacity: disabled ? 0.65 : 1,
      })}
    >
      {loading && <ActivityIndicator color={color} accessible={false} />}
      <NativeText style={{ ...textStyle("label"), color }}>
        <ForegroundContext.Provider value={color}>{children}</ForegroundContext.Provider>
      </NativeText>
    </Pressable>
  );
}

const keyboardType = { email: "email-address", tel: "phone-pad", url: "url", number: "numeric" } as const;

export const Input = forwardRef<ComponentRef<typeof TextInput>, InputProps>(function Input({
  label, placeholder, helperText, error, required, disabled, type = "text", autoComplete, value, defaultValue, onChangeText,
}, ref) {
  const theme = useTheme();
  const keyboard = type in keyboardType ? keyboardType[type as keyof typeof keyboardType] : "default";
  useVoiceOverAnnouncement(error);
  return (
    <View style={{ gap: spacing.xs }}>
      <NativeText style={{ ...textStyle("label"), color: theme.text }}>{label}{required && " *"}</NativeText>
      <TextInput
        ref={ref}
        accessibilityLabel={required ? `${label}, required` : label}
        accessibilityHint={[helperText, error].filter(Boolean).join(". ") || undefined}
        accessibilityState={{ disabled }}
        editable={!disabled}
        keyboardType={keyboard}
        secureTextEntry={type === "password"}
        autoComplete={autoComplete as ComponentProps<typeof TextInput>["autoComplete"]}
        autoCapitalize={type === "email" || type === "password" || type === "url" ? "none" : undefined}
        placeholder={placeholder}
        placeholderTextColor={theme.textSecondary}
        value={value}
        defaultValue={defaultValue}
        onChangeText={onChangeText}
        style={{
          ...textStyle("body"), color: theme.text, backgroundColor: theme.background,
          minHeight: minTouchTarget, minWidth: minTouchTarget,
          paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderWidth: 1,
          borderColor: error ? theme.error : theme.border, borderRadius: radii.control, opacity: disabled ? 0.65 : 1,
        }}
      />
      {helperText && <NativeText style={{ ...textStyle("caption"), color: theme.textSecondary }}>{helperText}</NativeText>}
      {error && <NativeText accessibilityLiveRegion="assertive" style={{ ...textStyle("caption"), color: theme.error }}>{error}</NativeText>}
    </View>
  );
});

export function Badge({ variant = "neutral", children }: BadgeProps) {
  const theme = useTheme();
  const { backgroundColor, color } = badgeColors(theme, variant);
  return (
    <View style={{ alignSelf: "flex-start", backgroundColor, borderRadius: radii.pill, paddingHorizontal: spacing.md, paddingVertical: spacing.xs }}>
      <NativeText style={{ ...textStyle("label"), color }}>
        <ForegroundContext.Provider value={color}>{children}</ForegroundContext.Provider>
      </NativeText>
    </View>
  );
}

export function Alert({ variant = "info", accessibilityLabel, children }: AlertProps) {
  const theme = useTheme();
  const { backgroundColor, color, borderColor } = alertColors(theme, variant);
  const urgent = variant === "error" || variant === "warning";
  const label = accessibilityLabel?.trim() || undefined;
  useVoiceOverAnnouncement(label ?? alertMessage(children));
  return (
    <View
      accessible
      accessibilityLabel={label}
      accessibilityRole={urgent ? "alert" : undefined}
      accessibilityLiveRegion={urgent ? "assertive" : "polite"}
      style={{ backgroundColor, borderColor, borderStartWidth: 3, borderRadius: radii.control, padding: spacing.md }}
    >
      <NativeText style={{ ...textStyle("body"), color }}>
        <ForegroundContext.Provider value={color}>{children}</ForegroundContext.Provider>
      </NativeText>
    </View>
  );
}

const touchTarget = { minHeight: minTouchTarget, minWidth: minTouchTarget };
const centered = { alignItems: "center", justifyContent: "center" } as const;

export function Pill({ children, selected = false, disabled = false, onPress, accessibilityLabel }: PillProps) {
  const theme = useTheme();
  const { color, ...colors } = selectionColors(theme, selected);
  const style = {
    ...colors, ...centered, alignSelf: "flex-start" as const, borderWidth: 1, borderRadius: radii.pill,
    flexDirection: "row" as const, gap: spacing.xs,
    paddingHorizontal: spacing.md, paddingVertical: spacing.xs, opacity: disabled ? 0.65 : 1,
  };
  const content = <>
    {selected && <View
      testID="courtside-pill-selection" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ width: 6, height: 10, borderRightWidth: 2, borderBottomWidth: 2, borderColor: color, transform: [{ rotate: "45deg" }] }}
    />}
    <NativeText style={{ ...textStyle("label"), color }}>
      <ForegroundContext.Provider value={color}>{children}</ForegroundContext.Provider>
    </NativeText>
  </>;
  return onPress ? (
    <Pressable
      accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ selected, disabled }}
      disabled={disabled} onPress={onPress}
      style={({ pressed }) => ({ ...style, ...touchTarget, borderColor: pressed ? theme.text : style.borderColor })}
    >{content}</Pressable>
  ) : (
    <View accessible={!!accessibilityLabel} accessibilityLabel={accessibilityLabel} style={style}>{content}</View>
  );
}

export function Tabs({ items, value, onChange, accessibilityLabel }: TabsProps) {
  const theme = useTheme();
  return (
    <View accessibilityRole="tablist" accessibilityLabel={accessibilityLabel} style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
      {items.map(({ id, label, badge }) => {
        const selected = id === value;
        const { color, ...colors } = selectionColors(theme, selected);
        return (
          <Pressable
            key={id} accessibilityRole="tab" accessibilityLabel={badge ? `${label} ${badge}` : label}
            accessibilityState={{ selected }} onPress={() => onChange(id)}
            style={({ pressed }) => ({
              ...colors, ...touchTarget, ...centered, borderWidth: 1, borderRadius: radii.control,
              borderColor: pressed ? theme.text : colors.borderColor,
              flexDirection: "row", gap: spacing.sm, paddingHorizontal: spacing.md,
            })}
          >
            <NativeText style={{
              ...textStyle("label"), color,
              ...(selected ? { fontWeight: "700", textDecorationLine: "underline" } as const : {}),
            }}>{label}</NativeText>
            {badge && <NativeText style={{ ...textStyle("caption"), color }}>{badge}</NativeText>}
          </Pressable>
        );
      })}
    </View>
  );
}

type NativeFocusTarget = Parameters<typeof findNodeHandle>[0];

export type NativeModalProps = ModalProps & { returnFocusRef?: RefObject<NativeFocusTarget> };

function focusAccessibilityNode(node: NativeFocusTarget | undefined) {
  if (node == null) return;
  if (Platform.OS === "web") {
    if (typeof node === "object" && "focus" in node && typeof node.focus === "function") node.focus();
    return;
  }
  const handle = findNodeHandle(node);
  if (handle != null) AccessibilityInfo.setAccessibilityFocus(handle);
}

function Overlay({
  open, onClose, title, children, closeLabel = "Close", returnFocusRef, sheet,
}: NativeModalProps & { sheet?: boolean }) {
  const theme = useTheme();
  const heading = useRef<ComponentRef<typeof NativeText>>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    const justClosed = wasOpen.current && !open;
    wasOpen.current = open;
    if (!justClosed || Platform.OS === "ios" || !returnFocusRef) return;
    const frame = requestAnimationFrame(() => focusAccessibilityNode(returnFocusRef.current));
    return () => cancelAnimationFrame(frame);
  }, [open, returnFocusRef]);

  return (
    <NativeModal
      transparent visible={open} presentationStyle="overFullScreen" onRequestClose={onClose}
      onShow={() => { if (open) focusAccessibilityNode(heading.current); }}
      onDismiss={() => { if (Platform.OS === "ios" && !open) focusAccessibilityNode(returnFocusRef?.current); }}
    >
      <View style={{
        flex: 1, alignItems: "center", justifyContent: sheet ? "flex-end" : "center",
        backgroundColor: "rgba(0, 0, 0, 0.55)", paddingHorizontal: sheet ? 0 : spacing.xl,
      }}>
        <View accessibilityViewIsModal style={{
          width: "100%", maxWidth: maxWidth.content, backgroundColor: theme.surface, padding: spacing.xl,
          borderTopLeftRadius: radii.card, borderTopRightRadius: radii.card, borderRadius: sheet ? 0 : radii.card,
          borderWidth: 1, borderColor: theme.border, gap: spacing.md,
        }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.md }}>
            <NativeText ref={heading} accessible accessibilityRole="header" {...(Platform.OS === "web" ? { tabIndex: -1 } : {})}
              style={{ ...textStyle("subheading"), color: theme.text, flex: 1 }}>{title}</NativeText>
            <Pressable
              accessibilityRole="button" accessibilityLabel={closeLabel} onPress={onClose}
              style={({ pressed }) => ({
                ...touchTarget, ...centered, borderWidth: 1, borderRadius: radii.control,
                borderColor: pressed ? theme.text : theme.border,
              })}
            ><NativeText style={{ ...textStyle("subheading"), color: theme.text }}>×</NativeText></Pressable>
          </View>
          {children}
        </View>
      </View>
    </NativeModal>
  );
}

export function Modal(props: NativeModalProps) {
  return <Overlay {...props} />;
}

export function Sheet(props: NativeModalProps) {
  return <Overlay {...props} sheet />;
}

export function Avatar({ name, src, size = "md", accessibilityLabel }: AvatarProps) {
  const theme = useTheme();
  const label = accessibilityLabel ?? name;
  const dimension = avatarSizes[size];
  const style = { width: dimension, height: dimension, borderRadius: radii.pill };
  if (src) return <Image source={{ uri: src }} accessible accessibilityRole="image" accessibilityLabel={label} style={style} />;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={{ ...style, ...centered, backgroundColor: theme.accent }}>
      <NativeText style={{ ...textStyle("label"), color: theme.onAccent }}>{avatarInitials(name)}</NativeText>
    </View>
  );
}

export function EmptyState({ title, description, actionLabel, onAction, icon }: EmptyStateProps) {
  const theme = useTheme();
  return (
    <View style={{ alignSelf: "center", alignItems: "center", width: "100%", maxWidth: maxWidth.content, gap: spacing.sm }}>
      {icon != null && <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{icon}</View>}
      <NativeText accessibilityRole="header" style={{ ...textStyle("subheading"), color: theme.text, textAlign: "center" }}>{title}</NativeText>
      {description && <NativeText style={{ ...textStyle("body"), color: theme.textSecondary, textAlign: "center" }}>{description}</NativeText>}
      {actionLabel && onAction && <Button onPress={onAction}>{actionLabel}</Button>}
    </View>
  );
}

export function RatingBadge({ rating, label = "Elo", tier, provisional, accessibilityLabel }: RatingBadgeProps) {
  const theme = useTheme();
  return (
    <View accessible accessibilityLabel={accessibilityLabel} style={{
      alignSelf: "flex-start", flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", gap: spacing.sm,
      backgroundColor: theme.surface, borderRadius: radii.pill, paddingHorizontal: spacing.md, paddingVertical: spacing.xs,
    }}>
      <NativeText style={{ ...textStyle("label"), color: theme.textSecondary }}>{label}</NativeText>
      <NativeText style={{ ...textStyle("metric"), color: theme.text }}>{rating}</NativeText>
      {tier && <NativeText style={{ ...textStyle("caption"), color: theme.textSecondary }}>{tier}</NativeText>}
      {provisional && <NativeText style={{ ...textStyle("caption"), color: theme.textSecondary }}>Provisional</NativeText>}
    </View>
  );
}

export function Progress({ label, value }: ProgressProps) {
  const theme = useTheme();
  const percent = progressValue(value);
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label}
      accessibilityValue={percent === undefined ? { text: "In progress" } : { min: 0, max: 100, now: percent }}
      style={{ gap: spacing.xs }}>
      <Text variant="label">{label} · {percent === undefined ? "In progress" : `${percent}%`}</Text>
      <View style={{
        height: spacing.sm, backgroundColor: theme.hud.scrubberTrack, borderColor: theme.border,
        borderWidth: 1, borderRadius: radii.pill, overflow: "hidden",
      }}>
        {percent !== undefined && <View style={{ flex: 1, width: `${percent}%`, backgroundColor: theme.hud.scrubberFill }} />}
      </View>
    </View>
  );
}

export function HudCallout({ label, value, unit, status }: HudCalloutProps) {
  const { hud } = useTheme();
  const reading = hudValue(value);
  return (
    <View accessible style={{
      alignSelf: "flex-start", flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", gap: spacing.xs,
      paddingVertical: spacing.xs, paddingHorizontal: spacing.sm, backgroundColor: hud.calloutBg,
      borderColor: hud.calloutBorder, borderWidth: 1, borderRadius: radii.control,
    }}>
      <NativeText style={{ ...textStyle("label"), color: hud.calloutText, flexShrink: 1 }}>{label}</NativeText>
      {reading !== undefined && <NativeText style={{ ...textStyle("metric"), color: hud.calloutText, flexShrink: 1 }}>
        {reading}{unit && ` ${unit}`}
      </NativeText>}
      {(status || reading === undefined) && <NativeText style={{ ...textStyle("caption"), color: hud.calloutText, flexShrink: 1 }}>
        {status ?? "Not measured"}
      </NativeText>}
    </View>
  );
}

export function LeaderboardRow({ rank, name, avatarSrc, metric, delta, badge, isCurrentUser, onPress }: LeaderboardRowProps) {
  const theme = useTheme();
  const style = {
    flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: spacing.sm,
    minHeight: minTouchTarget, minWidth: minTouchTarget, padding: spacing.sm,
    borderColor: isCurrentUser ? theme.primary : theme.border, borderWidth: 1, borderRadius: radii.control,
    backgroundColor: isCurrentUser ? theme.surface : theme.background,
  } as const;
  const content = <>
    <Text variant="label">#{rank}</Text>
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><Avatar name={name} src={avatarSrc} size="sm" /></View>
    <View style={{ flexGrow: 1, flexShrink: 1, minWidth: minTouchTarget }}>
      <Text variant="label">{name}{isCurrentUser && " (You)"}</Text>
    </View>
    <Text variant="metric">{metric}</Text>
    {delta && <Text variant="caption">{delta}</Text>}
    {badge && <Badge variant="neutral">{badge}</Badge>}
  </>;
  const accessibilityLabel = leaderboardRowLabel({ rank, name, isCurrentUser, metric, delta, badge });
  return onPress
    ? <Pressable accessible accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress}
      style={({ pressed }) => ({ ...style, backgroundColor: pressed ? theme.surface : style.backgroundColor })}>{content}</Pressable>
    : <View accessible accessibilityLabel={accessibilityLabel} style={style}>{content}</View>;
}
