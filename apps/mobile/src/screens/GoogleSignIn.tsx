import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import * as SecureStore from "expo-secure-store";
import { Alert, Button, Card, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, radii, spacing } from "@courtside/ui/tokens";
import { ApiError, finishPendingLogout, signOut, type BearerLogin, type SignUpRole } from "../api/auth";
import { completeGoogle, exchangeGoogle, type PendingGoogle } from "../api/google";
import { setLogoutPending } from "../api/pending-logout";
import { expectCookieSession } from "../api/session-storage";
import { cancelNativeGoogle, nativeGoogleCredential, nativeGoogleReady, startWebGoogle, webGoogleReturn, type GoogleCredential } from "../auth/google-oauth";
import { AuthInput } from "./AuthInput";
import { activeTermsVersion, TermsAcceptance } from "./TermsAcceptance";
import { authErrorMessage, ageDenial, birthDateError, birthDateHelp } from "./auth-form";

const unavailable = "Google sign-in isn't available yet. Use your email and password.";
const failed = "Google sign-in didn't finish. Try again.";
const pendingKey = "courtside.google.pending";
const forgetPending = () => {
  if (Platform.OS !== "web") void SecureStore.deleteItemAsync(pendingKey).catch(() => undefined);
};
// The API has no endpoint that clears its pending cookie, so a discarded web registration is refused here
// until the callback of a sign-in started afterwards shows that the cookie was replaced.
const discardedKey = "courtside.google.discarded";
const startedKey = "courtside.google.started";
// The API's lifetime for one sign-in attempt.
const startLifetime = 10 * 60 * 1000;
function abandonPending() {
  forgetPending();
  if (Platform.OS !== "web") return;
  try {
    window.sessionStorage.removeItem(startedKey);
    window.localStorage.setItem(discardedKey, "1");
  } catch { /* storage blocked: the cookie still expires on its own */ }
}
function noteStart() {
  try { window.sessionStorage.setItem(startedKey, String(Date.now())); } catch { /* a discarded registration stays refused */ }
}
/** Whether a web return may still carry a discarded registration. A start vouches for one return in its own tab. */
function returnRefused(registration: boolean) {
  try {
    const started = Number(window.sessionStorage.getItem(startedKey));
    window.sessionStorage.removeItem(startedKey);
    if (registration && Date.now() - started < startLifetime) window.localStorage.removeItem(discardedKey);
    return !!window.localStorage.getItem(discardedKey);
  } catch { return false; }
}
/** Ends a session the server granted for a sign-in this screen refuses. */
const revoke = (login: BearerLogin) => signOut(login.accessToken).catch(() => {
  if (Platform.OS === "web") setLogoutPending(true);
});
const expired = "That Google sign-in expired. Start again with Continue with Google.";

function message(error: unknown) {
  if (!(error instanceof ApiError)) return failed;
  // A server without the endpoint yet, or without Google credentials.
  if (error.status === 404 || error.code === "GOOGLE_OAUTH_NOT_CONFIGURED") return unavailable;
  if (error.code === "ACCOUNT_LINK_REQUIRED") {
    return "An account already uses this email. Sign in with your password, then link Google from your account settings.";
  }
  if (error.code === "GOOGLE_EMAIL_UNVERIFIED") return "Verify your email with Google, then try again.";
  if (error.code === "PENDING_TOKEN_INVALID") return expired;
  if (error.code === "ROLE_INELIGIBLE") return "Coaches must be 18 or older.";
  if (["GOOGLE_TOKEN_INVALID", "GOOGLE_OAUTH_UNAVAILABLE", "OAUTH_CODE_EXCHANGE_FAILED", "OAUTH_CANCELLED"].includes(error.code)) return failed;
  return authErrorMessage(error);
}

/** Web has no pending token or prefill: both stay in the API's HttpOnly cookie. */
type Pending = Partial<Omit<PendingGoogle, "pendingToken">>;

function Registration({ pending, active, onDone, onDiscard, onCancel }: {
  pending: Pending; active: () => boolean; onDone: (login: BearerLogin) => Promise<void>; onDiscard: (error: ApiError) => void; onCancel: () => void;
}) {
  const theme = useTheme();
  const [name, setName] = useState(pending.prefill?.name ?? "");
  const [role, setRole] = useState<SignUpRole>("player");
  const [dateOfBirth, setDateOfBirth] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const termsVersion = activeTermsVersion();

  async function create() {
    const problem = birthDateError(dateOfBirth) ?? (accepted ? undefined : "Accept the Terms and Privacy Policy to continue.");
    setError(problem);
    if (problem) return;
    const denial = ageDenial(dateOfBirth, role);
    if (denial) {
      onDiscard(new ApiError(403, denial, failed));
      return;
    }
    setBusy(true);
    try {
      const pendingToken = Platform.OS === "web" ? undefined : await SecureStore.getItemAsync(pendingKey) ?? undefined;
      if (!active() || (Platform.OS !== "web" && !pendingToken)) {
        onDiscard(new ApiError(401, "PENDING_TOKEN_INVALID", expired));
        return;
      }
      await onDone(await completeGoogle({ pendingToken, role, dateOfBirth,
        ...(name.trim() ? { name: name.trim() } : {}) }));
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status === 403 || cause.code === "PENDING_TOKEN_INVALID")) {
        onDiscard(cause);
        return;
      }
      setError(message(cause));
      setBusy(false);
    }
  }

  return (
    <Card>
      <View style={{ gap: spacing.md }}>
        <Text variant="subheading">Finish creating your account</Text>
        {pending.prefill && <Text>{pending.prefill.email}</Text>}
        <AuthInput label="Name" placeholder="Your name" autoComplete="name" value={name} onChangeText={setName} disabled={busy} />
        <View accessibilityRole="radiogroup" accessibilityLabel="Account type" style={{ flexDirection: "row", gap: spacing.sm }}>
          {(["player", "coach"] as const).map((option) => <Pressable key={option} accessibilityRole="radio"
            accessibilityLabel={`I'm a ${option}`} aria-checked={role === option} accessibilityState={{ checked: role === option, disabled: busy }}
            disabled={busy} onPress={() => setRole(option)}
            style={{ minWidth: minTouchTarget, minHeight: minTouchTarget, justifyContent: "center", paddingHorizontal: spacing.md,
              borderRadius: radii.control, borderWidth: role === option ? 2 : 1, borderColor: role === option ? theme.primary : theme.border }}>
            <Text>{option === "player" ? "Player" : "Coach"}</Text>
          </Pressable>)}
        </View>
        <AuthInput label="Date of birth (YYYY-MM-DD)" placeholder="YYYY-MM-DD" value={dateOfBirth} onChangeText={setDateOfBirth} disabled={busy} />
        <Text variant="caption">{birthDateHelp}</Text>
        <TermsAcceptance version={termsVersion} accepted={accepted} onChange={setAccepted} />
        {error && <Alert variant="error">{error}</Alert>}
        <Button size="lg" loading={busy} onPress={() => void create()}>Create account</Button>
        <Button variant="ghost" disabled={busy} onPress={onCancel}>Cancel</Button>
      </View>
    </Card>
  );
}

export function useGoogleSignIn(onAuthenticated: (login: BearerLogin) => Promise<void>, onAgeBlocked: () => void, ageBlocked: boolean) {
  const [pending, setPending] = useState<Pending>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const authenticated = useRef(onAuthenticated);
  authenticated.current = onAuthenticated;
  const current = useRef(pending);
  current.current = pending;

  // Bumped when the screen goes away, so a late answer neither signs in nor stores a token.
  const run = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; run.current++; cancelNativeGoogle(); };
  }, []);

  const finish = useCallback(async (credential: GoogleCredential, wanted: () => boolean) => {
    const result = await exchangeGoogle(credential);
    if (!wanted()) return;
    if (!("status" in result)) return authenticated.current(result);
    const { pendingToken, ...rest } = result;
    await SecureStore.setItemAsync(pendingKey, pendingToken);
    if (!wanted()) return forgetPending();
    setPending(rest);
  }, []);

  useEffect(() => {
    // A token left by a registration this screen no longer holds is useless.
    forgetPending();
    const returned = webGoogleReturn();
    if (!returned) return;
    const refused = returnRefused(returned.registration);
    if (returned.registration && !ageBlocked && !refused) {
      expectCookieSession();
      setPending({});
    } else if (returned.error) {
      setNotice(message(new ApiError(400, returned.error, failed)));
    }
  }, []);

  // The pending registration and its prefill are dropped as soon as the server would refuse them.
  useEffect(() => {
    if (!pending?.expiresAt) return;
    const timer = setTimeout(() => { abandonPending(); setPending(undefined); setNotice(expired); }, Math.min(Date.parse(pending.expiresAt) - Date.now(), 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [pending]);

  function discard(error: ApiError) {
    abandonPending();
    setPending(undefined);
    if (error.code === "AGE_INELIGIBLE") onAgeBlocked();
    else setNotice(message(error));
  }

  const isActive = (registration: Pending) => mounted.current && current.current === registration
    && (registration.expiresAt === undefined || Date.parse(registration.expiresAt) > Date.now());

  async function start() {
    if (ageBlocked) return;
    const id = ++run.current;
    const wanted = () => run.current === id;
    setNotice(undefined);
    setBusy(true);
    try {
      if (Platform.OS === "web") {
        if (!await finishPendingLogout()) {
          setNotice("We couldn't finish signing you out. Check your connection and try again.");
          setBusy(false);
          return;
        }
        if (!wanted()) return;
        expectCookieSession();
        // The page is leaving for Google, so the button stays busy.
        if (await startWebGoogle(wanted)) {
          if (wanted()) noteStart();
          return;
        }
        setNotice(unavailable);
      } else if (!nativeGoogleReady()) {
        setNotice(unavailable);
      } else {
        const credential = await nativeGoogleCredential(wanted);
        if (credential && wanted()) await finish(credential, wanted);
      }
    } catch (error) {
      if (wanted()) setNotice(message(error));
    }
    setBusy(false);
  }

  return {
    busy, notice, start: () => void start(),
    registration: pending && <Registration pending={pending} active={() => isActive(pending)} onDiscard={discard}
      onDone={async (login) => {
        const wanted = isActive(pending);
        forgetPending();
        if (wanted) await onAuthenticated(login);
        else await revoke(login);
      }}
      onCancel={() => { abandonPending(); setPending(undefined); }} />,
  };
}
