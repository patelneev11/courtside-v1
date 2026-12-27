import { useState } from "react";
import { Text as NativeText, View } from "react-native";
import { Alert, Badge, Button, Card, Text, useTheme } from "@courtside/ui/native";
import { spacing, typeScale } from "@courtside/ui/tokens";
import type { Account, SignUpRole } from "../api/auth";
import { ProfileForm } from "./ProfileForm";
import { sectionError, type OwnerProfile } from "./profile-data";
import { RouteHeading } from "./RouteHeading";
import { authErrorMessage } from "./auth-form";

const roleLabel = { player: "Player", coach: "Coach", admin: "Admin" };

export function SetupScreen({ account, role, accessToken, checking, checkFailed, onRetry, onSignIn, onSignedOut, onSkip, onSaved }: {
  account: Account;
  role?: SignUpRole;
  accessToken?: string;
  checking?: boolean;
  checkFailed?: boolean;
  onRetry: () => void;
  onSignIn: () => void;
  onSignedOut: () => Promise<void>;
  onSkip: () => void;
  onSaved: (profile: OwnerProfile) => void;
}) {
  const theme = useTheme();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  async function leaveSetup() {
    if (loading) return;
    setLoading(true);
    setError(undefined);
    try {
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
          ) : null}
          {account.name && !accessToken && (
            <NativeText accessibilityRole="header" aria-level={2} style={{ ...typeScale.heading, fontFamily: "Inter", color: theme.text }}>
              {account.name}
            </NativeText>
          )}
          <Text>{account.email}</Text>
          {account.roles.map((accountRole) => <Badge key={accountRole} variant="accent">{roleLabel[accountRole]}</Badge>)}
          {accessToken && role && (checking ? <Text>Loading your profile…</Text> : checkFailed ? (
            <>
              <Alert variant="error">{sectionError}</Alert>
              <Button variant="secondary" onPress={onRetry}>Retry profile setup</Button>
            </>
          ) : (
            <ProfileForm account={account} role={role} token={accessToken} setup onSaved={onSaved} onSavingChange={setSaving} />
          ))}
          {error && <Alert variant="error">{error}</Alert>}
          {!accessToken && <Button onPress={onSignIn}>Sign in to continue</Button>}
          {accessToken && !checking && <Button variant="ghost" disabled={saving || loading} onPress={onSkip}>Skip for now</Button>}
          <Button variant="secondary" loading={loading} disabled={saving} onPress={() => { void leaveSetup(); }}>
            {accessToken ? (loading ? "Signing out" : "Sign out") : "Back to Welcome"}
          </Button>
        </View>
      </Card>
    </View>
  );
}
