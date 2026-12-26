import { useRef, useState } from "react";
import { View, type TextInput } from "react-native";
import { Alert, Button, Card } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { signIn, type BearerLogin } from "../api/auth";
import { AuthInput } from "./AuthInput";
import { RouteHeading } from "./RouteHeading";
import { emailError, passwordError, useAuthForm } from "./auth-form";

type Props = {
  initialEmail: string;
  accountCreated: boolean;
  sessionExpired?: boolean;
  onAuthenticated: (login: BearerLogin) => Promise<void>;
  onSwitch: () => void;
};

export function SignInScreen({ initialEmail, accountCreated, sessionExpired, onAuthenticated, onSwitch }: Props) {
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const emailInput = useRef<TextInput>(null);
  const passwordInput = useRef<TextInput>(null);
  const { loading, error, fields, editField, submit } = useAuthForm((field) => {
    (field === "password" ? passwordInput : emailInput).current?.focus();
  });

  function enterAccount() {
    void submit(
      { email: emailError(email, "login"), password: passwordError(password, "login") },
      async () => onAuthenticated(await signIn({ email: email.trim(), password })),
      () => setPassword(""),
    );
  }

  return (
    <View style={{ gap: spacing.lg }}>
      <RouteHeading>Sign in</RouteHeading>
      {sessionExpired && <Alert variant="info">Sign in again to continue.</Alert>}
      {error ? <Alert variant="error">{error}</Alert> : accountCreated && (
        <Alert variant="success">Account created. Sign in to continue.</Alert>
      )}
      <Card>
        <View style={{ gap: spacing.md }}>
          <AuthInput
            ref={emailInput} label="Email" placeholder="you@example.com" type="email" required disabled={loading}
            autoComplete="email" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => passwordInput.current?.focus()}
            value={email} error={fields.email} onChangeText={(value) => { setEmail(value); editField("email", emailError(value, "login")); }}
          />
          <AuthInput
            ref={passwordInput} label="Password" placeholder="Enter your password" type="password" required disabled={loading}
            autoComplete="current-password" returnKeyType="done" submitBehavior="submit" onSubmitEditing={enterAccount}
            value={password} error={fields.password} onChangeText={(value) => { setPassword(value); editField("password", passwordError(value, "login")); }}
          />
          <Button size="lg" loading={loading} onPress={enterAccount}>{loading ? "Signing in" : "Sign in"}</Button>
        </View>
      </Card>
      <Button variant="ghost" disabled={loading} onPress={onSwitch}>New to Courtside? Create account</Button>
    </View>
  );
}
