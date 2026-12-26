import { useRef, useState, type KeyboardEvent } from "react";
import { findNodeHandle, AccessibilityInfo, Platform, Pressable, View, type TextInput } from "react-native";
import { Alert, Button, Card, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, radii, spacing } from "@courtside/ui/tokens";
import { ApiError, signUp, type Account, type SignUpRole } from "../api/auth";
import { AuthInput } from "./AuthInput";
import { RouteHeading } from "./RouteHeading";
import { ageIneligibleMessage, birthDateError, birthDateHelp, emailError, nameError, passwordError, passwordHelp, useAuthForm } from "./auth-form";

const roles = [
  { value: "player", label: "I'm a player", description: "Book courts, lessons and classes." },
  { value: "coach", label: "I'm a coach", description: "Set up your profile to teach on Courtside." },
] as const;
const roleBorderWidths = { selected: 2, unselected: 1 };

export function SignupAgeNotice({ onSignIn }: { onSignIn: () => void }) {
  return (
    <View style={{ gap: spacing.lg }}>
      <RouteHeading>Sign-up unavailable</RouteHeading>
      <Alert variant="error">{ageIneligibleMessage}</Alert>
      <Button variant="ghost" onPress={onSignIn}>Go to Sign in</Button>
    </View>
  );
}

export function SignUpScreen({ onCreated, onAgeBlocked, onSwitch }: {
  onCreated: (account: Account, role: SignUpRole) => void;
  onAgeBlocked: () => void;
  onSwitch: () => void;
}) {
  const theme = useTheme();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [dateOfBirth, setDateOfBirth] = useState("");
  const [role, setRole] = useState<SignUpRole>();
  const nameInput = useRef<TextInput>(null);
  const emailInput = useRef<TextInput>(null);
  const passwordInput = useRef<TextInput>(null);
  const birthDateInput = useRef<TextInput>(null);
  const roleInput = useRef<View>(null);
  const coachInput = useRef<View>(null);
  const { loading, error, errorCode, clearError, fields, editField, submit } = useAuthForm((field) => {
    const target = { name: nameInput, email: emailInput, password: passwordInput, dateOfBirth: birthDateInput, role: roleInput }[field].current;
    if (field === "role" && Platform.OS !== "web") {
      const handle = findNodeHandle(role === "coach" ? coachInput.current : roleInput.current);
      if (handle != null) AccessibilityInfo.setAccessibilityFocus(handle);
    } else if (field === "role" && role === "coach") {
      coachInput.current?.focus();
    } else {
      target?.focus();
    }
  });

  function selectRole(value: SignUpRole) {
    setRole(value);
    editField("role");
    if (errorCode === "ROLE_INELIGIBLE" && value === "player") clearError();
  }

  function handleRoleKeyDown(event: KeyboardEvent, index: number) {
    if (loading) return;
    if (event.key === " " || event.key === "Spacebar") {
      event.preventDefault();
      selectRole(roles[index].value);
      return;
    }
    const direction = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
    if (!direction) return;
    event.preventDefault();
    const next = (index + direction + roles.length) % roles.length;
    selectRole(roles[next].value);
    (next === 0 ? roleInput : coachInput).current?.focus();
  }

  function createAccount() {
    void submit(
      {
        name: nameError(name), email: emailError(email, "signup"), password: passwordError(password, "signup"),
        dateOfBirth: birthDateError(dateOfBirth), role: role ? undefined : "Choose player or coach.",
      },
      async () => {
        if (!role) return;
        let account: Account;
        try {
          account = await signUp({ name: name.trim(), email: email.trim(), password, role, dateOfBirth });
        } catch (cause) {
          if (!(cause instanceof ApiError && cause.code === "AGE_INELIGIBLE")) throw cause;
          onAgeBlocked();
          return;
        }
        onCreated(account, role);
      },
    );
  }

  return (
    <View style={{ gap: spacing.lg }}>
      <RouteHeading>Create your account</RouteHeading>
      {error && <Alert variant="error">{error}</Alert>}
      {errorCode === "ROLE_INELIGIBLE" && (
        <Button variant="secondary" onPress={() => {
          selectRole("player");
          if (Platform.OS === "web") roleInput.current?.focus();
          else {
            const handle = findNodeHandle(roleInput.current);
            if (handle != null) AccessibilityInfo.setAccessibilityFocus(handle);
          }
        }}>Sign up as a player</Button>
      )}
      <Card>
        <View style={{ gap: spacing.md }}>
          <AuthInput
            ref={nameInput} label="Name" placeholder="Your name" required disabled={loading}
            autoComplete="name" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => emailInput.current?.focus()}
            value={name} error={fields.name} onChangeText={(value) => { setName(value); editField("name", nameError(value)); }}
          />
          <AuthInput
            ref={emailInput} label="Email" placeholder="you@example.com" type="email" required disabled={loading}
            autoComplete="email" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => passwordInput.current?.focus()}
            value={email} error={fields.email} onChangeText={(value) => { setEmail(value); editField("email", emailError(value, "signup")); }}
          />
          <AuthInput
            ref={passwordInput} label="Password" placeholder="Enter a password" type="password" required disabled={loading}
            autoComplete="new-password" returnKeyType="next" submitBehavior="submit"
            onSubmitEditing={() => birthDateInput.current?.focus()} helperText={passwordHelp}
            value={password} error={fields.password} onChangeText={(value) => { setPassword(value); editField("password", passwordError(value, "signup")); }}
          />
          <AuthInput
            ref={birthDateInput} label="Date of birth" placeholder="YYYY-MM-DD" required disabled={loading}
            autoComplete="birthdate-full" returnKeyType="done" submitBehavior="submit"
            onSubmitEditing={createAccount} helperText={birthDateHelp}
            value={dateOfBirth} error={fields.dateOfBirth}
            onChangeText={(value) => { setDateOfBirth(value); editField("dateOfBirth", birthDateError(value)); }}
          />
          <View style={{ gap: spacing.xs }}>
            <Text variant="label">How will you use Courtside?</Text>
            <View accessibilityRole="radiogroup" accessibilityLabel="How will you use Courtside?" style={{ gap: spacing.sm }}>
              {roles.map(({ value, label, description }, index) => (
                <Pressable
                  key={value}
                  ref={index === 0 ? roleInput : coachInput}
                  accessibilityRole="radio"
                  accessibilityLabel={`${label}. ${description} ${index + 1} of 2`}
                  aria-checked={role === value}
                  accessibilityState={{ checked: role === value, selected: role === value }}
                  {...(Platform.OS === "web" ? {
                    tabIndex: (role ? role === value : index === 0) ? 0 : -1,
                    onKeyDown: (event: KeyboardEvent) => handleRoleKeyDown(event, index),
                  } : {})}
                  disabled={loading}
                  onPress={() => selectRole(value)}
                  style={{
                    minWidth: minTouchTarget, minHeight: minTouchTarget, justifyContent: "center",
                    paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
                    borderRadius: radii.control, borderWidth: roleBorderWidths[role === value ? "selected" : "unselected"],
                    borderColor: role === value ? theme.primary : theme.border, backgroundColor: theme.background,
                  }}
                >
                  <Text variant="label">{role === value ? `◉ ${label} · Selected` : `○ ${label}`}</Text>
                  <Text variant="caption">{description}</Text>
                </Pressable>
              ))}
            </View>
            {fields.role && <Alert variant="error">{fields.role}</Alert>}
          </View>
          <Button size="lg" loading={loading} onPress={createAccount}>
            {loading ? "Creating account" : "Create account"}
          </Button>
        </View>
      </Card>
      <Button variant="ghost" disabled={loading} onPress={onSwitch}>Already have an account? Sign in</Button>
    </View>
  );
}
