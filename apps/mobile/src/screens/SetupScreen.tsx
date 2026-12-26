import { useState } from "react";
import { View } from "react-native";
import { Alert, Badge, Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { ApiError, signOut, type Account, type SignUpRole } from "../api/auth";
import { RouteHeading } from "./RouteHeading";
import { authErrorMessage } from "./auth-form";

const roleLabel = { player: "Player", coach: "Coach", admin: "Admin" };

export function SetupScreen({ account, role, accessToken, onSignIn, onSignedOut }: {
  account: Account;
  role?: SignUpRole;
  accessToken?: string;
  onSignIn: () => void;
  onSignedOut: () => Promise<void>;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  async function leaveSetup() {
    if (loading) return;
    setLoading(true);
    setError(undefined);
    try {
      if (accessToken) {
        try {
          await signOut(accessToken);
        } catch (cause) {
          if (!(cause instanceof ApiError && cause.code === "UNAUTHENTICATED")) throw cause;
        }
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
      <RouteHeading>{role ? `${roleLabel[role]} Setup` : "Account setup"}</RouteHeading>
      <Card>
        <View style={{ gap: spacing.md }}>
          {!accessToken ? (
            <Alert variant="success">Account created. Sign in to continue setting up your profile.</Alert>
          ) : role ? (
            <Text>{role === "player" ? "Set up your player profile to book courts, lessons and classes." : "Set up your coach profile to teach on Courtside."} Profile editing isn't available in this version.</Text>
          ) : (
            <Text>Player and coach setup isn't available for this account.</Text>
          )}
          {account.name && <Text variant="heading">{account.name}</Text>}
          <Text>{account.email}</Text>
          {account.roles.map((accountRole) => <Badge key={accountRole} variant="accent">{roleLabel[accountRole]}</Badge>)}
          {error && <Alert variant="error">{error}</Alert>}
          {!accessToken && <Button onPress={onSignIn}>Sign in to continue</Button>}
          <Button variant="secondary" loading={loading} onPress={() => { void leaveSetup(); }}>
            {accessToken ? (loading ? "Signing out" : "Sign out") : "Back to Welcome"}
          </Button>
        </View>
      </Card>
    </View>
  );
}
