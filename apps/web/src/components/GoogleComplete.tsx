"use client";

import { Button, Card, Input, Text, useTheme } from "@courtside/ui/web";
import { minTouchTarget, spacing } from "@courtside/ui/tokens";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore, type FormEvent } from "react";
import { AuthError, completeGoogleSignUp, takeGoogleReturnTo } from "@/lib/auth";
import { DateField } from "./DateField";
import { ErrorAlert, Screen, visuallyHidden } from "./Screen";

const restartMessages = new Map([
  ["AGE_INELIGIBLE", "You must be at least 13 to create a Courtside account."],
  ["ROLE_INELIGIBLE", "You must be 18 or older to sign up as a coach. If you’re 13–17, start again and choose Player."],
  ["PENDING_TOKEN_INVALID", "Your Google registration session is no longer valid. Return to sign in and start again."],
  ["EMAIL_IN_USE", "There’s already a Courtside account with this email. Sign in with your email and password."],
]);

const retryMessages = new Map([
  ["VALIDATION_ERROR", "Check your details and try again. If this continues, the Terms and Privacy Policy version may have changed."],
  ["CSRF_INVALID", "We couldn’t verify this request. Try again with browser cookies enabled."],
  ["GOOGLE_OAUTH_NOT_CONFIGURED", "Google registration is unavailable right now. Try signing up with email instead."],
  ["SERVICE_UNAVAILABLE", "Google registration is temporarily unavailable. Try again later."],
  ["RATE_LIMITED", "Too many attempts. Wait a few minutes and try again."],
]);
const subscribe = () => () => {};

export function GoogleComplete({ termsVersion, returnTo }: { termsVersion?: string; returnTo?: string | string[] }) {
  const theme = useTheme();
  const router = useRouter();
  const [dateOfBirth, setDateOfBirth] = useState("");
  const [dateError, setDateError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; restart?: boolean }>();
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  const disabled = loading || !hydrated;
  const version = termsVersion?.trim();
  const policyUrl = process.env.NEXT_PUBLIC_TERMS_PRIVACY_URL?.trim();
  const policy = version && policyUrl && URL.canParse(policyUrl) ? new URL(policyUrl) : undefined;
  const policyAvailable = policy?.protocol === "https:" && !policy.username && !policy.password;
  const choiceStyle = { display: "flex", alignItems: "center", gap: spacing.sm, minHeight: minTouchTarget };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || error?.restart || !version || !policyAvailable) return;
    const data = new FormData(event.currentTarget);
    const role = data.get("role");
    if ((role !== "player" && role !== "coach") || !dateOfBirth || data.get("acceptedTerms") !== "on") return;
    const today = new Date().toISOString().slice(0, 10);
    if (dateOfBirth > today) {
      setDateError("Enter a date of birth that isn’t in the future.");
      event.currentTarget.querySelector<HTMLInputElement>('[name="dateOfBirth"]')?.focus();
      return;
    }
    const age = Number(today.slice(0, 4)) - Number(dateOfBirth.slice(0, 4))
      - (today.slice(5) < dateOfBirth.slice(5) ? 1 : 0);
    if (age < 13 || (age < 18 && role === "coach")) {
      setDateError(age < 13 ? "You must be at least 13 to create a Courtside account."
        : "You must be 18 or older to sign up as a coach. If you’re 13–17, choose Player.");
      event.currentTarget.querySelector<HTMLInputElement>('[name="dateOfBirth"]')?.focus();
      return;
    }
    const name = String(data.get("name") ?? "").trim();
    if (name.length > 120) {
      setError({ message: "Use no more than 120 characters for your display name." });
      event.currentTarget.querySelector<HTMLInputElement>('[name="name"]')?.focus();
      return;
    }
    setLoading(true);
    setError(undefined);
    try {
      await completeGoogleSignUp({ role, dateOfBirth, acceptedTerms: true, termsVersion: version, ...(name && { name }) });
      router.replace(takeGoogleReturnTo(returnTo));
    } catch (failure) {
      const code = failure instanceof AuthError ? failure.code : "";
      const restart = restartMessages.get(code);
      if (restart) takeGoogleReturnTo();
      setError(restart ? { message: restart, restart: true } : {
        message: retryMessages.get(code) ?? (failure instanceof TypeError
          ? "Check your internet connection and try again."
          : "We couldn’t finish creating your account. Try again."),
      });
      setLoading(false);
    }
  }

  return <Screen title="Finish creating your account" body="Confirm a few details to finish signing up with Google.">
    <Card>
      <div style={{ display: "grid", gap: spacing.lg }}>
        <ErrorAlert message={policyAvailable ? error?.message : "The current Terms and Privacy Policy are unavailable. Google registration is temporarily unavailable."} />
        <div role="status" style={visuallyHidden}>{loading && "Creating your account"}</div>
        {policyAvailable && !error?.restart && (
          <form onSubmit={submit} method="post" style={{ display: "grid", gap: spacing.lg }}>
            <fieldset disabled={disabled} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
              <legend style={{ padding: 0 }}><Text variant="label">How will you use Courtside?</Text></legend>
              <label style={choiceStyle}><input type="radio" name="role" value="player" required style={{ accentColor: theme.primary }} onChange={() => setDateError(undefined)} /><Text>Player</Text></label>
              <label style={choiceStyle}><input type="radio" name="role" value="coach" required style={{ accentColor: theme.primary }} onChange={() => setDateError(undefined)} /><Text>Coach</Text></label>
            </fieldset>
            <DateField name="dateOfBirth" label="Date of birth" value={dateOfBirth} disabled={disabled} error={dateError}
              onChangeText={(value) => { setDateOfBirth(value); setDateError(undefined); }} />
            <Text variant="caption">Players aged 13–17 start with private profiles, participation, and location settings. Coaches must be 18 or older.</Text>
            <Input name="name" label="Display name (optional)" autoComplete="nickname" disabled={disabled} />
            <Link href={policy.href} style={{ ...choiceStyle, color: theme.text }}>Read the Terms and Privacy Policy (version {version})</Link>
            <label style={choiceStyle}>
              <input type="checkbox" name="acceptedTerms" required disabled={disabled} style={{ accentColor: theme.primary }} />
              <Text>I accept the Terms and Privacy Policy.</Text>
            </label>
            <Button type="submit" size="lg" loading={loading} disabled={!hydrated}>{loading ? "Creating account" : "Create account"}</Button>
          </form>
        )}
        <Link href="/sign-in" style={{ display: "inline-flex", alignItems: "center", minHeight: minTouchTarget, color: theme.text }}>
          Back to sign in
        </Link>
      </div>
    </Card>
  </Screen>;
}
