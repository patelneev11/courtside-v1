import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { Alert, Button, Card, Icon, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, radii, spacing } from "@courtside/ui/tokens";
import { ApiError, type BearerLogin, type SignUpRole } from "../api/auth";
import { completeGoogle, exchangeGoogle, type PendingGoogle } from "../api/google";
import { returnedGoogleCredential, startGoogleSignIn, type GoogleCredential } from "../auth/google-oauth";
import { AuthInput } from "./AuthInput";
import { authErrorMessage, birthDateError, birthDateHelp } from "./auth-form";

const unavailable = "Google sign-in isn't available yet. Use your email and password.";
const failed = "Google sign-in didn't finish. Try again.";

function message(error: unknown) {
  if (!(error instanceof ApiError)) return failed;
  // A server without the endpoint yet, or without Google credentials.
  if (error.status === 404 || error.status === 503) return unavailable;
  if (error.code === "ACCOUNT_LINK_REQUIRED") return "An account with this email isn't verified yet. Sign in with your password instead.";
  if (error.code === "GOOGLE_EMAIL_UNVERIFIED") return "Verify your email with Google, then try again.";
  if (error.code === "GOOGLE_TOKEN_INVALID") return failed;
  return authErrorMessage(error);
}

function Registration({ pending, onDone, onCancel }: {
  pending: PendingGoogle; onDone: (login: BearerLogin) => Promise<void>; onCancel: () => void;
}) {
  const theme = useTheme();
  const [name, setName] = useState(pending.prefill.name ?? "");
  const [role, setRole] = useState<SignUpRole>("player");
  const [dateOfBirth, setDateOfBirth] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function create() {
    const problem = birthDateError(dateOfBirth) ?? (accepted ? undefined : "Accept the Terms and Privacy Policy to continue.");
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      await onDone(await completeGoogle({ pendingToken: pending.pendingToken, role, dateOfBirth,
        ...(name.trim() ? { name: name.trim() } : {}) }));
    } catch (cause) {
      setError(message(cause));
      setBusy(false);
    }
  }

  return (
    <Card>
      <View style={{ gap: spacing.md }}>
        <Text variant="subheading">Finish creating your account</Text>
        <Text>{pending.prefill.email}</Text>
        <AuthInput label="Name" placeholder="Your name" autoComplete="name" value={name} onChangeText={setName} disabled={busy} />
        <View accessibilityRole="radiogroup" accessibilityLabel="Account type" style={{ flexDirection: "row", gap: spacing.sm }}>
          {(["player", "coach"] as const).map((option) => <Button key={option} variant={role === option ? "primary" : "secondary"}
            accessibilityLabel={`I'm a ${option}${role === option ? ", selected" : ""}`} onPress={() => setRole(option)}>
            {option === "player" ? "Player" : "Coach"}
          </Button>)}
        </View>
        <AuthInput label="Date of birth (YYYY-MM-DD)" placeholder="YYYY-MM-DD" value={dateOfBirth} onChangeText={setDateOfBirth} disabled={busy} />
        <Text variant="caption">{birthDateHelp}</Text>
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: accepted }} aria-checked={accepted}
          accessibilityLabel="I accept the Terms and Privacy Policy" onPress={() => setAccepted(!accepted)}
          style={{ minHeight: minTouchTarget, flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
          <View style={{ width: 24, height: 24, borderWidth: 2, borderRadius: radii.control, borderColor: theme.primary, alignItems: "center", justifyContent: "center" }}>
            {accepted && <Icon name="check" size={16} color={theme.primary} />}
          </View>
          <Text>I accept the Terms and Privacy Policy</Text>
        </Pressable>
        {error && <Alert variant="error">{error}</Alert>}
        <Button size="lg" loading={busy} onPress={() => void create()}>Create account</Button>
        <Button variant="ghost" disabled={busy} onPress={onCancel}>Cancel</Button>
      </View>
    </Card>
  );
}

export function useGoogleSignIn(onAuthenticated: (login: BearerLogin) => Promise<void>) {
  const [pending, setPending] = useState<PendingGoogle>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const authenticated = useRef(onAuthenticated);
  authenticated.current = onAuthenticated;

  const finish = useCallback(async ({ idToken, nonce }: GoogleCredential) => {
    setBusy(true);
    setNotice(undefined);
    try {
      const result = await exchangeGoogle(idToken, nonce);
      if ("status" in result) setPending(result);
      else await authenticated.current(result);
    } catch (error) {
      setNotice(message(error));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    const credential = returnedGoogleCredential();
    if (credential) void finish(credential);
  }, [finish]);

  function start() {
    setNotice(undefined);
    if (!startGoogleSignIn((credential) => void finish(credential), () => setNotice(failed))) setNotice(unavailable);
  }

  return {
    busy, notice, start,
    registration: pending && <Registration pending={pending} onDone={onAuthenticated} onCancel={() => setPending(undefined)} />,
  };
}
