import { useId, useState, type Ref } from "react";
import { Platform, TextInput, View, type TextInputProps } from "react-native";
import { Button, Input, Text, useTheme, type InputProps } from "@courtside/ui/native";
import { fonts, minTouchTarget, radii, spacing, typeScale } from "@courtside/ui/tokens";

type FormInputProps = Omit<InputProps, "type"> & {
  type?: InputProps["type"] | "decimal";
  ref?: Ref<TextInput>;
} & Pick<TextInputProps, "returnKeyType" | "onSubmitEditing" | "submitBehavior" | "autoCapitalize" | "autoCorrect">;

const birthDateAutocomplete: Record<string, string> = {
  "birthdate-month": "bday-month", "birthdate-day": "bday-day", "birthdate-year": "bday-year",
};

export function AuthInput({ type, onSubmitEditing, returnKeyType, submitBehavior, autoCapitalize, autoCorrect, ref, ...props }: FormInputProps) {
  const [passwordVisible, setPasswordVisible] = useState(false);
  const theme = useTheme();
  const hintId = useId();
  if (!ref && !onSubmitEditing && autoCapitalize === undefined && autoCorrect === undefined && type !== "password" && type !== "decimal") return <Input {...props} type={type} />;

  const { label, required, disabled, helperText, error, autoComplete, ...input } = props;
  const hint = [helperText, error].filter(Boolean).join(". ");
  const autocomplete = Platform.OS === "web" && autoComplete ? birthDateAutocomplete[autoComplete] ?? autoComplete : autoComplete;
  return (
    <View style={{ gap: spacing.xs }}>
      <Text variant="label">{label}{required ? " *" : ""}</Text>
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
        style={{
          ...typeScale.body, fontFamily: fonts.sans[0], color: theme.text, backgroundColor: theme.background,
          minHeight: minTouchTarget, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderWidth: 1,
          borderColor: error ? theme.error : theme.border, borderRadius: radii.control, opacity: disabled ? 0.65 : 1,
        }}
      />
      <View nativeID={hintId}>
        {helperText && <Text variant="caption">{helperText}</Text>}
        {error && <View accessibilityLiveRegion="assertive"><Text variant="caption">{error}</Text></View>}
      </View>
      {type === "password" && (
        <Button variant="ghost" disabled={disabled} onPress={() => setPasswordVisible((current) => !current)}>
          {passwordVisible ? "Hide password" : "Show password"}
        </Button>
      )}
    </View>
  );
}
