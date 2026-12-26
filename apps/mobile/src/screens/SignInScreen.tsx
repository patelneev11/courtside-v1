import { useState } from "react";
import { View } from "react-native";
import { Alert, Button, Card, Input, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { signIn } from "../api/auth";
import { emailError, useAuthForm, type AuthScreenProps } from "./auth-form";

export function SignInScreen({ onAuthenticated, onSwitch }: AuthScreenProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { loading, error, fieldError, editField, submit } = useAuthForm(onAuthenticated);

  function enterAccount() {
    void submit(
      { email: emailError(email.trim()), password: password ? undefined : "Enter your password." },
      () => signIn({ email: email.trim(), password }),
    );
  }

  return (
    <View style={{ gap: spacing.lg }}>
      <View style={{ gap: spacing.xs }}>
        <Text variant="display">Welcome back</Text>
        <Text>Sign in to your Courtside account.</Text>
      </View>
      <Card>
        <View style={{ gap: spacing.md }}>
          {error && <Alert variant="error">{error}</Alert>}
          <Input
            label="Email" placeholder="you@example.com" type="email" required disabled={loading}
            value={email} error={fieldError("email")} onChangeText={(value) => { setEmail(value); editField("email"); }}
          />
          <Input
            label="Password" placeholder="Enter your password" type="password" required disabled={loading}
            value={password} error={fieldError("password")} onChangeText={(value) => { setPassword(value); editField("password"); }}
          />
          <Button size="lg" loading={loading} onPress={enterAccount}>Sign in</Button>
        </View>
      </Card>
      <Button variant="ghost" disabled={loading} onPress={onSwitch}>New to Courtside? Sign up</Button>
    </View>
  );
}
