import { useState } from "react";
import { Pressable, View } from "react-native";
import { Alert, Button, Card, Input, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, radii, spacing } from "@courtside/ui/tokens";
import { signUp, type SignUpRole } from "../api/auth";
import { emailError, useAuthForm, type AuthScreenProps } from "./auth-form";

const roles = [
  { value: "player", label: "Player" },
  { value: "coach", label: "Coach" },
] as const;

export function SignUpScreen({ onAuthenticated, onSwitch }: AuthScreenProps) {
  const theme = useTheme();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [role, setRole] = useState<SignUpRole>("player");
  const { loading, error, fieldError, editField, submit } = useAuthForm(onAuthenticated);

  function createAccount() {
    void submit(
      {
        name: name.trim() ? undefined : "Enter your full name.",
        email: emailError(email.trim()),
        password: password ? undefined : "Enter your password.",
        confirmPassword: !confirmation ? "Confirm your password." : password !== confirmation ? "Passwords must match." : undefined,
      },
      () => signUp({ name: name.trim(), email: email.trim(), password, role }),
    );
  }

  return (
    <View style={{ gap: spacing.lg }}>
      <View style={{ gap: spacing.xs }}>
        <Text variant="display">Create your account</Text>
        <Text>Join Courtside as a player or coach.</Text>
      </View>
      <Card>
        <View style={{ gap: spacing.md }}>
          {error && <Alert variant="error">{error}</Alert>}
          <Input
            label="Full name" placeholder="Your full name" required disabled={loading}
            value={name} error={fieldError("name")} onChangeText={(value) => { setName(value); editField("name"); }}
          />
          <Input
            label="Email" placeholder="you@example.com" type="email" required disabled={loading}
            value={email} error={fieldError("email")} onChangeText={(value) => { setEmail(value); editField("email"); }}
          />
          <Input
            label="Password" placeholder="Enter a password" type="password" required disabled={loading}
            value={password} error={fieldError("password")}
            onChangeText={(value) => { setPassword(value); editField("password"); editField("confirmPassword"); }}
          />
          <Input
            label="Confirm password" placeholder="Re-enter your password" type="password" required disabled={loading}
            value={confirmation} error={fieldError("confirmPassword")}
            onChangeText={(value) => { setConfirmation(value); editField("confirmPassword"); }}
          />
          <View style={{ gap: spacing.xs }}>
            <Text variant="label">Account role</Text>
            <View accessibilityRole="radiogroup" accessibilityLabel="Account role" style={{ flexDirection: "row", gap: spacing.sm }}>
              {roles.map(({ value, label }) => (
                <Pressable
                  key={value}
                  accessibilityRole="radio"
                  aria-checked={role === value}
                  disabled={loading}
                  onPress={() => { setRole(value); editField("role"); }}
                  style={{
                    flex: 1, minHeight: minTouchTarget, alignItems: "center", justifyContent: "center",
                    borderRadius: radii.control, borderWidth: role === value ? 2 : 1,
                    borderColor: role === value ? theme.primary : theme.border,
                    backgroundColor: theme.background,
                  }}
                >
                  <Text variant="label">{label}</Text>
                </Pressable>
              ))}
            </View>
            {fieldError("role") && <Alert variant="error">{fieldError("role")}</Alert>}
          </View>
          <Button size="lg" loading={loading} onPress={createAccount}>
            {loading ? "Creating account…" : "Create account"}
          </Button>
        </View>
      </Card>
      <Button variant="ghost" disabled={loading} onPress={onSwitch}>Already have an account? Sign in</Button>
    </View>
  );
}
