import { useState } from "react";
import { View } from "react-native";
import { Alert, Badge, Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { ApiError, signOut, type BearerLogin } from "../api/auth";
import { authErrorMessage } from "./auth-form";

const roleLabel = { player: "Player", coach: "Coach", admin: "Admin" };

export function WelcomeScreen({ loading, sessionCheckFailed, onRetry, onSignUp, onSignIn }: {
  loading: boolean;
  sessionCheckFailed: boolean;
  onRetry: () => void;
  onSignUp: () => void;
  onSignIn: () => void;
}) {
  return (
    <View style={{ gap: spacing.lg }}>
      <Text variant="display">Courtside</Text>
      <Text>Book courts, lessons and classes near you.</Text>
      <View accessibilityLiveRegion="polite">
        {loading && <Text>Loading…</Text>}
      </View>
      {!loading && (
        <View style={{ gap: spacing.sm }}>
          {sessionCheckFailed && (
            <>
              <Alert variant="error">We couldn't check your session. Try again.</Alert>
              <Button variant="ghost" onPress={onRetry}>Try again</Button>
            </>
          )}
          <Button size="lg" onPress={onSignUp}>Create account</Button>
          <Button variant="secondary" onPress={onSignIn}>Sign in</Button>
        </View>
      )}
    </View>
  );
}

export function AccountScreen({ login, onSignedOut }: { login: BearerLogin; onSignedOut: () => Promise<void> }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const { session: { account }, accessToken } = login;

  async function leaveAccount() {
    if (loading) return;
    setLoading(true);
    setError(undefined);
    try {
      try {
        await signOut(accessToken);
      } catch (cause) {
        if (!(cause instanceof ApiError && cause.code === "UNAUTHENTICATED")) throw cause;
      }
      await onSignedOut();
    } catch (cause) {
      setError(authErrorMessage(cause));
    } finally {
      setLoading(false);
    }
  }

  return (
    <View style={{ gap: spacing.lg }}>
      <Text variant="display">Welcome to Courtside</Text>
      <Card>
        <View style={{ gap: spacing.md }}>
          {account.name && <Text variant="heading">{account.name}</Text>}
          <Text>{account.email}</Text>
          {account.roles.map((role) => <Badge key={role} variant="accent">{roleLabel[role]}</Badge>)}
          {error && <Alert variant="error">{error}</Alert>}
          <Button variant="secondary" loading={loading} onPress={() => { void leaveAccount(); }}>
            {loading ? "Signing out" : "Sign out"}
          </Button>
        </View>
      </Card>
    </View>
  );
}
