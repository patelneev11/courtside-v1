import { useId, useState, type Ref } from "react";
import { Platform, Pressable, Text as Label, TextInput, View, type TextInputProps } from "react-native";
import { Button, Input, Text, useTheme, type InputProps } from "@courtside/ui/native";
import { fonts, minTouchTarget, radii, spacing, typeScale } from "@courtside/ui/tokens";
import { inter } from "../design/brand";
import { isDark } from "../design/glass";

type FormInputProps = Omit<InputProps, "type"> & {
  type?: InputProps["type"] | "decimal";
  ref?: Ref<TextInput>;
} & Pick<TextInputProps, "returnKeyType" | "onSubmitEditing" | "submitBehavior" | "autoCapitalize" | "autoCorrect" | "onFocus" | "onBlur">
  & {
    onPasswordVisibilityChange?: (visible: boolean) => void;
    /** The sign-in reference's field: no asterisk, and Show/Hide inside the control. */
    inline?: boolean;
    onToggleFocus?: (focused: boolean) => void;
  };

const birthDateAutocomplete: Record<string, string> = {
  "birthdate-month": "bday-month", "birthdate-day": "bday-day", "birthdate-year": "bday-year",
};

export function AuthInput({ type, onSubmitEditing, returnKeyType, submitBehavior, autoCapitalize, autoCorrect, ref, onPasswordVisibilityChange, inline, onToggleFocus, ...props }: FormInputProps) {
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [focused, setFocused] = useState(false);
  const theme = useTheme();
  const hintId = useId();
  if (!ref && !onSubmitEditing && autoCapitalize === undefined && autoCorrect === undefined && type !== "password" && type !== "decimal") return <Input {...props} type={type} />;

  const { label, required, disabled, helperText, error, autoComplete, onFocus, onBlur, ...input } = props;
  const hint = [helperText, error].filter(Boolean).join(". ");
  const autocomplete = Platform.OS === "web" && autoComplete ? birthDateAutocomplete[autoComplete] ?? autoComplete : autoComplete;
  function toggle() {
    setPasswordVisible(!passwordVisible);
    onPasswordVisibilityChange?.(!passwordVisible);
  }
  const field = (
      <TextInput
        {...input} ref={ref}
        accessibilityLabel={required ? `${label}, required` : label}
        accessibilityHint={hint || undefined} aria-describedby={hint ? hintId : undefined}
        accessibilityState={{ disabled }} editable={!disabled}
        keyboardType={type === "decimal" ? "decimal-pad" : type === "number" ? "numeric" : type === "email" ? "email-address" : "default"}
        autoCapitalize={autoCapitalize ?? (type === "email" || type === "password" ? "none" : undefined)} autoCorrect={autoCorrect}
        autoComplete={autocomplete as TextInputProps["autoComplete"]} secureTextEntry={type === "password" && !passwordVisible}
        returnKeyType={returnKeyType} submitBehavior={submitBehavior} blurOnSubmit={submitBehavior === "blurAndSubmit"}
        onSubmitEditing={onSubmitEditing} placeholderTextColor={theme.textSecondary}
        onFocus={(event) => { setFocused(true); onFocus?.(event); }}
        onBlur={(event) => { setFocused(false); onBlur?.(event); }}
        style={inline ? { ...typeScale.body, fontFamily: fonts.sans[0], color: theme.text, flex: 1, minWidth: 0, minHeight: 50, paddingHorizontal: 14, outlineWidth: 0 } : {
          ...typeScale.body, fontFamily: fonts.sans[0], color: theme.text, backgroundColor: theme.background,
          minHeight: minTouchTarget, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderWidth: 1,
          borderColor: error ? theme.error : theme.border, borderRadius: radii.control, opacity: disabled ? 0.65 : 1,
        }}
      />
  );
  return (
    <View style={{ gap: inline ? 6 : spacing.xs }}>
      {inline ? <Label style={[inter(600), { fontSize: 14, lineHeight: 20, color: theme.text }]}>{label}</Label>
        : <Text variant="label">{label}{required ? " *" : ""}</Text>}
      {inline ? (
        <View style={{ flexDirection: "row", alignItems: "center", borderWidth: focused ? 2 : 1, padding: focused ? 0 : 1,
          borderRadius: radii.control, opacity: disabled ? 0.65 : 1,
          borderColor: error ? theme.error : focused ? theme.primary : theme.border,
          backgroundColor: isDark(theme.background) ? "#111315" : "#FFFFFF" }}>
          {field}
          {type === "password" && (
            <Pressable accessibilityRole="button" accessibilityLabel={passwordVisible ? "Hide password" : "Show password"}
              disabled={disabled} onPress={toggle} onFocus={() => onToggleFocus?.(true)} onBlur={() => onToggleFocus?.(false)}
              // Keeps focus in the input, so tapping Show/Hide doesn't dismiss a phone keyboard.
              {...(Platform.OS === "web" ? { onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault() } : {})}
              style={{ minWidth: 56, minHeight: minTouchTarget, marginRight: 3, alignItems: "center", justifyContent: "center" }}>
              <Label style={[inter(600), { fontSize: 14, color: theme.text }]}>{passwordVisible ? "Hide" : "Show"}</Label>
            </Pressable>
          )}
        </View>
      ) : field}
      <View nativeID={hintId}>
        {helperText && <Text variant="caption">{helperText}</Text>}
        {error && <View accessibilityLiveRegion="assertive"><Text variant="caption">{error}</Text></View>}
      </View>
      {type === "password" && !inline && (
        <Button variant="ghost" disabled={disabled} onPress={toggle}>
          {passwordVisible ? "Hide password" : "Show password"}
        </Button>
      )}
    </View>
  );
}
