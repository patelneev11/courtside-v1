import { createContext, useContext } from "react";
import { ActivityIndicator, Pressable, Text as NativeText, TextInput, View } from "react-native";
import { getTheme, minTouchTarget, radii, spacing } from "../tokens/index.js";
import type { Theme } from "../tokens/index.js";
import { alertColors, badgeColors, buttonColors, typography } from "../styles.js";
import type { AlertProps, BadgeProps, ButtonProps, ContentProps, InputProps, TextProps, ThemeProviderProps } from "../types.js";

export type * from "../types.js";

const ThemeContext = createContext<Theme>(getTheme("light"));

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
  const heading = variant === "display" || variant === "heading" || variant === "subheading";
  return (
    <NativeText accessibilityRole={heading ? "header" : undefined} style={{ ...textStyle(variant), color: theme.text }}>
      {children}
    </NativeText>
  );
}

export function Button({ variant = "primary", size = "md", loading = false, disabled = false, onPress, children }: ButtonProps) {
  const theme = useTheme();
  const { color, backgroundColor } = buttonColors(theme, variant);
  return (
    <Pressable
      accessibilityRole="button"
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
      <NativeText style={{ ...textStyle("label"), color }}>{children}</NativeText>
    </Pressable>
  );
}

const keyboardType = { email: "email-address", tel: "phone-pad", url: "url", number: "numeric" } as const;

export function Input({
  label, placeholder, helperText, error, required, disabled, type = "text", value, defaultValue, onChangeText,
}: InputProps) {
  const theme = useTheme();
  const keyboard = type in keyboardType ? keyboardType[type as keyof typeof keyboardType] : "default";
  return (
    <View style={{ gap: spacing.xs }}>
      <NativeText style={{ ...textStyle("label"), color: theme.text }}>{label}{required && " *"}</NativeText>
      <TextInput
        accessibilityLabel={required ? `${label}, required` : label}
        accessibilityHint={[helperText, error].filter(Boolean).join(". ") || undefined}
        accessibilityState={{ disabled }}
        editable={!disabled}
        keyboardType={keyboard}
        secureTextEntry={type === "password"}
        autoCapitalize={type === "email" || type === "password" || type === "url" ? "none" : undefined}
        placeholder={placeholder}
        placeholderTextColor={theme.textSecondary}
        value={value}
        defaultValue={defaultValue}
        onChangeText={onChangeText}
        style={{
          ...textStyle("body"), color: theme.text, backgroundColor: theme.background, minHeight: minTouchTarget,
          paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderWidth: 1,
          borderColor: error ? theme.error : theme.border, borderRadius: radii.control, opacity: disabled ? 0.65 : 1,
        }}
      />
      {helperText && <NativeText style={{ ...textStyle("caption"), color: theme.textSecondary }}>{helperText}</NativeText>}
      {error && <NativeText accessibilityLiveRegion="assertive" style={{ ...textStyle("caption"), color: theme.error }}>{error}</NativeText>}
    </View>
  );
}

export function Badge({ variant = "neutral", children }: BadgeProps) {
  const theme = useTheme();
  const { backgroundColor, color } = badgeColors(theme, variant);
  return (
    <View style={{ alignSelf: "flex-start", backgroundColor, borderRadius: radii.pill, paddingHorizontal: spacing.md, paddingVertical: spacing.xs }}>
      <NativeText style={{ ...textStyle("label"), color }}>{children}</NativeText>
    </View>
  );
}

export function Alert({ variant = "info", children }: AlertProps) {
  const theme = useTheme();
  const { backgroundColor, color, borderColor } = alertColors(theme, variant);
  const urgent = variant === "error" || variant === "warning";
  return (
    <View
      accessible
      accessibilityRole={urgent ? "alert" : undefined}
      accessibilityLiveRegion={urgent ? "assertive" : "polite"}
      style={{ backgroundColor, borderColor, borderStartWidth: 3, borderRadius: radii.control, padding: spacing.md }}
    >
      <NativeText style={{ ...textStyle("body"), color }}>{children}</NativeText>
    </View>
  );
}
