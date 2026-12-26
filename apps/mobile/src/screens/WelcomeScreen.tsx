import { useState } from "react";
import { View } from "react-native";
import { Alert, Badge, Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { ApiError, signOut, type AuthSession } from "../api/auth";
import { authErrorMessage } from "./auth-form";

const roleLabel = { player: "Player", coach: "Coach", admin: "Admin" };

export function WelcomeScreen({ session, onSignedOut }: { session: AuthSession; onSignedOut: () => void }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const { user, token } = session;

  async function leaveAccount() {
    if (loading) return;
    setLoading(true);
    setError(undefined);
    try {
      await signOut(token);
      onSignedOut();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) onSignedOut();
      else setError(authErrorMessage(cause));
    } finally {
      setLoading(false);
    }
  }

  return (
    <View style={{ gap: spacing.lg }}>
      <Text variant="display">Welcome to Courtside</Text>
      <Card>
        <View style={{ gap: spacing.md }}>
          <Text variant="heading">{user.name}</Text>
          <Text>{user.email}</Text>
          <Badge variant="accent">{roleLabel[user.role]}</Badge>
          {error && <Alert variant="error">{error}</Alert>}
          <Button variant="secondary" loading={loading} onPress={() => { void leaveAccount(); }}>Sign out</Button>
        </View>
      </Card>
    </View>
  );
}
