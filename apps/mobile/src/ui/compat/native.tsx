import { Children, createContext, isValidElement, useContext, useEffect, useId, useRef, type ReactNode, type Ref } from "react";
import { AccessibilityInfo, ActivityIndicator, Platform, Pressable, Text as NativeText, TextInput, View, type TextInputProps } from "react-native";
import { getTheme, minTouchTarget, radii, spacing, typeScale, type ThemeMode } from "./tokens";

type ContentProps = { children?: ReactNode };
type ButtonProps = ContentProps & {
  variant?: "primary" | "secondary" | "ghost";
  size?: "md" | "lg";
  loading?: boolean;
  disabled?: boolean;
  onPress?: () => void;
};
export type InputProps = {
  label: string;
  name?: string;
  placeholder?: string;
  helperText?: string;
  error?: string;
  required?: boolean;
  disabled?: boolean;
  type?: "text" | "email" | "password" | "tel" | "url" | "search" | "number";
  value?: string;
  defaultValue?: string;
  onChangeText?: (value: string) => void;
  ref?: Ref<TextInput>;
  theme?: ReturnType<typeof getTheme>;
} & Pick<TextInputProps, "autoComplete" | "returnKeyType" | "onSubmitEditing" | "submitBehavior">;

const ThemeContext = createContext(getTheme("light"));

export function ThemeProvider({ mode, children }: ContentProps & { mode: ThemeMode }) {
  return <ThemeContext.Provider value={getTheme(mode)}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  return useContext(ThemeContext);
}

function textStyle(variant: keyof typeof typeScale) {
  return { ...typeScale[variant], fontFamily: variant === "metric" ? "JetBrains Mono" : "Inter" };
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
    if (!isValidElement<{ children?: ReactNode; accessibilityLabel?: string }>(child)) return "";
    return child.props.accessibilityLabel?.trim() || alertMessage(child.props.children);
  }).filter(Boolean).join(" ");
}

export function ScreenContainer({ children }: ContentProps) {
  const theme = useTheme();
  return <View style={{ flex: 1, padding: spacing.xl, backgroundColor: theme.background }}>{children}</View>;
}

export function Card({ children }: ContentProps) {
  const theme = useTheme();
  return <View style={{ padding: spacing.xl, borderRadius: radii.card, backgroundColor: theme.surface }}>{children}</View>;
}

export function Text({ variant = "body", children }: ContentProps & { variant?: keyof typeof typeScale }) {
  const theme = useTheme();
  const heading = variant === "display" || variant === "heading" || variant === "subheading";
  return <NativeText accessibilityRole={heading ? "header" : undefined} style={{ ...textStyle(variant), color: theme.text }}>{children}</NativeText>;
}

export function Button({ variant = "primary", size = "md", loading, disabled, onPress, children }: ButtonProps) {
  const theme = useTheme();
  const secondary = variant === "secondary";
  const ghost = variant === "ghost";
  const color = secondary ? theme.onAccent : ghost ? theme.text : theme.onPrimary;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!(disabled || loading), busy: !!loading }}
      disabled={disabled || loading}
      onPress={onPress}
      style={({ pressed }) => ({
        backgroundColor: secondary ? theme.accent : ghost ? "transparent" : theme.primary,
        borderWidth: 1, borderColor: pressed ? theme.text : secondary ? theme.border : "transparent",
        borderRadius: radii.control, minHeight: minTouchTarget + (size === "lg" ? spacing.sm : 0),
        minWidth: minTouchTarget, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm,
        flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.sm,
        opacity: disabled ? 0.65 : 1,
      })}
    >
      {loading && <ActivityIndicator color={color} accessible={false} />}
      <NativeText style={{ ...textStyle("label"), color }}>{children}</NativeText>
    </Pressable>
  );
}

const keyboard = { email: "email-address", tel: "phone-pad", url: "url", number: "numeric" } as const;

export function Input({ label, placeholder, helperText, error, required, disabled, type, value, defaultValue, onChangeText,
  ref, theme: themeOverride, autoComplete, returnKeyType, onSubmitEditing, submitBehavior }: InputProps) {
  const fallbackTheme = useTheme();
  const theme = themeOverride ?? fallbackTheme;
  const description = useId();
  useVoiceOverAnnouncement(error);
  return (
    <View style={{ gap: spacing.xs }}>
      <NativeText style={{ ...textStyle("label"), color: theme.text }}>{label}{required && " *"}</NativeText>
      <TextInput
        ref={ref}
        accessibilityLabel={required ? `${label}, required` : label}
        accessibilityHint={[helperText, error].filter(Boolean).join(". ") || undefined}
        aria-describedby={helperText || error ? description : undefined}
        accessibilityState={{ disabled }}
        editable={!disabled}
        keyboardType={type && type in keyboard ? keyboard[type as keyof typeof keyboard] : "default"}
        autoCapitalize={type === "email" || type === "password" || type === "url" ? "none" : undefined}
        secureTextEntry={type === "password"}
        autoComplete={autoComplete}
        returnKeyType={returnKeyType}
        onSubmitEditing={onSubmitEditing}
        submitBehavior={submitBehavior}
        blurOnSubmit={submitBehavior ? submitBehavior === "blurAndSubmit" : undefined}
        placeholder={placeholder}
        placeholderTextColor={theme.textSecondary}
        value={value}
        defaultValue={defaultValue}
        onChangeText={onChangeText}
        style={{
          ...textStyle("body"), color: theme.text, backgroundColor: theme.background,
          minHeight: minTouchTarget, paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
          borderWidth: 1, borderColor: error ? theme.error : theme.border, borderRadius: radii.control,
          opacity: disabled ? 0.65 : 1,
        }}
      />
      <View nativeID={description}>
        {helperText && <NativeText style={{ ...textStyle("caption"), color: theme.textSecondary }}>{helperText}</NativeText>}
        <NativeText accessibilityLiveRegion="assertive" style={{ ...textStyle("caption"), color: theme.error }}>{error}</NativeText>
      </View>
    </View>
  );
}

export function Badge({ children, variant = "neutral" }: ContentProps & { variant?: "primary" | "accent" | "neutral" }) {
  const theme = useTheme();
  const backgroundColor = variant === "primary" ? theme.primary : variant === "accent" ? theme.accent : theme.background;
  const color = variant === "primary" ? theme.onPrimary : variant === "accent" ? theme.onAccent : theme.textSecondary;
  return (
    <View style={{ alignSelf: "flex-start", backgroundColor, borderRadius: radii.pill, paddingHorizontal: spacing.md, paddingVertical: spacing.xs }}>
      <NativeText style={{ ...textStyle("label"), color }}>{children}</NativeText>
    </View>
  );
}

export function Alert({ children, variant = "info" }: ContentProps & { variant?: "info" | "success" | "error" | "warning" }) {
  const theme = useTheme();
  const urgent = variant === "error" || variant === "warning";
  useVoiceOverAnnouncement(urgent ? alertMessage(children) : undefined);
  const success = variant === "success";
  const borderColor = variant === "error" ? theme.error : variant === "warning" ? theme.primary : success ? theme.onAccent : theme.border;
  return (
    <View
      accessible accessibilityRole={urgent ? "alert" : undefined} accessibilityLiveRegion={urgent ? "assertive" : "polite"}
      style={{ backgroundColor: success ? theme.accent : theme.surface, borderColor, borderStartWidth: 3, borderRadius: radii.control, padding: spacing.md }}
    >
      <NativeText style={{ ...textStyle("body"), color: success ? theme.onAccent : theme.text }}>{children}</NativeText>
    </View>
  );
}
