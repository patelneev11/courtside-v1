"use client";

import { Alert, Button, Card, Input, Logo, Text, useTheme } from "@courtside/ui/web";
import { minTouchTarget, spacing, typeScale } from "@courtside/ui/tokens";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { AuthError, safeGoogleReturnTo, signIn, signUp, startGoogleSignIn, takeGoogleReturnTo, type Role } from "@/lib/auth";
import { focusHeading } from "@/lib/focus";
import { DateField } from "./DateField";
import { ErrorAlert, Screen, visuallyHidden } from "./Screen";
import { SignInRally } from "./SignInRally";
import styles from "./sign-in.module.css";

const copy = {
  "sign-up": {
    title: "Create your account",
    body: "Join Courtside as a player or coach.",
    submit: "Create account",
    busy: "Creating account",
    prompt: "Already have an account?",
    linkLabel: "Sign in",
    href: "/sign-in",
  },
  "sign-in": {
    title: "Sign in",
    body: "Sign in to your Courtside account.",
    submit: "Sign in",
    busy: "Signing in",
    prompt: "New to Courtside?",
    linkLabel: "Create account",
    href: "/sign-up",
  },
};

const errorMessages: Record<string, string> = {
  INVALID_CREDENTIALS: "Email or password is incorrect.",
  EMAIL_IN_USE: "We couldn't create an account with that email. Try signing in or use another email.",
  AGE_INELIGIBLE: "You must be at least 13 to create an account.",
  ROLE_INELIGIBLE: "You must be 18 or older to sign up as a coach.",
  VALIDATION_ERROR: "Check your details and try again.",
  RATE_LIMITED: "Too many attempts. Wait a few minutes and try again.",
};

const googleErrors = new Map([
  ["OAUTH_CANCELLED", "Google sign-in was cancelled. Try again or sign in with email and password."],
  ["ACCOUNT_LINK_REQUIRED", "You already have a Courtside account with this email. Sign in with your email and password, then link Google in Account settings."],
  ["OAUTH_STATE_INVALID", "Your Google sign-in session expired. Select Continue with Google to start again."],
  ["OAUTH_CODE_EXCHANGE_FAILED", "Google sign-in couldn’t be completed. Start again or sign in with email and password."],
  ["GOOGLE_TOKEN_INVALID", "We couldn’t verify your Google sign-in. Try again or sign in with email and password."],
  ["GOOGLE_EMAIL_UNVERIFIED", "Verify your email with Google before trying again, or sign in with email and password."],
  ["GOOGLE_OAUTH_NOT_CONFIGURED", "Google sign-in is unavailable. Sign in with email and password instead."],
  ["GOOGLE_OAUTH_UNAVAILABLE", "Google sign-in is temporarily unavailable. Try again later or sign in with email and password."],
  ["GOOGLE_ALREADY_LINKED", "This Google account is already linked to another Courtside account. Use a different Google account or sign in with email and password."],
  ["RATE_LIMITED", errorMessages.RATE_LIMITED],
]);

const roles: { value: Role; label: string }[] = [
  { value: "player", label: "I’m a player" },
  { value: "coach", label: "I’m a coach" },
];

// @courtside/ui Input has no autoComplete prop yet.
const autoComplete = {
  "sign-up": { name: "name", email: "email", password: "new-password", dateOfBirth: "bday" },
  "sign-in": { email: "username", password: "current-password" },
};

const fields = ["name", "email", "password", "dateOfBirth", "role"] as const;
type Errors = Partial<Record<(typeof fields)[number], string>>;

type Status =
  | { kind: "idle" | "loading" | "offline" | "created" }
  | { kind: "error"; code: string };

const subscribe = () => () => {};

function textSize(variant: keyof typeof typeScale) {
  const { fontSize, fontWeight, lineHeight } = typeScale[variant];
  return { fontSize, fontWeight, lineHeight: `${lineHeight}px` };
}

export function AuthForm({ mode, returnTo, googleError }: {
  mode: keyof typeof copy;
  returnTo?: string | string[];
  googleError?: string | string[];
}) {
  const theme = useTheme();
  const errorId = useId();
  const router = useRouter();
  const text = copy[mode];
  const isSignUp = mode === "sign-up";
  const linkRequired = !isSignUp && googleError === "ACCOUNT_LINK_REQUIRED";
  const destination = safeGoogleReturnTo(returnTo) ?? "/home";
  const alternateAuthHref = destination === "/home" ? text.href : `${text.href}?next=${encodeURIComponent(destination)}`;
  const form = useRef<HTMLFormElement>(null);
  const focused = useRef<HTMLElement>(null);
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [dateOfBirth, setDateOfBirth] = useState("");
  const [role, setRole] = useState<Role>();
  const [submitted, setSubmitted] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const loading = status.kind === "loading";
  const disabled = loading || !hydrated;
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [passwordFocused, setPasswordFocused] = useState(false);
  const [pop, setPop] = useState(false);

  function validate(): Errors {
    const address = email.trim();
    const passwordLength = Array.from(password).length;
    const errors: Errors = {};
    if (isSignUp && !name.trim()) errors.name = "Enter your name.";
    if (!isSignUp && !address) errors.email = "Enter your email.";
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) errors.email = "Enter an email address, like name@example.com.";
    if (!isSignUp && !password) errors.password = "Enter your password.";
    if (isSignUp && passwordLength < 12) errors.password = "Use at least 12 characters.";
    if (passwordLength > 128) errors.password = "Use no more than 128 characters.";
    if (isSignUp && !dateOfBirth) errors.dateOfBirth = "Enter your date of birth.";
    else if (isSignUp && new Date(dateOfBirth) > new Date()) errors.dateOfBirth = "Enter a date of birth in the past.";
    if (isSignUp && !role) errors.role = "Choose player or coach.";
    return errors;
  }

  const errors = submitted ? validate() : {};

  const errorMessage =
    status.kind === "offline" ? "You’re offline. Check your connection and try again."
    : status.kind === "error" ? errorMessages[status.code] ?? "Something went wrong. Try again."
    : undefined;
  const googleErrorMessage = typeof googleError === "string" && googleError
    ? googleErrors.get(googleError) ?? "Google sign-in couldn’t be completed. Try again or sign in with email and password."
    : undefined;
  const continueWithGoogle = () => startGoogleSignIn(returnTo);

  useEffect(() => {
    for (const [field, value] of Object.entries(autoComplete[mode])) {
      form.current?.querySelector(`[name="${field}"]`)?.setAttribute("autocomplete", value);
    }
  }, [mode]);

  const [rejected, setRejected] = useState(false);

  // Input only marks itself invalid when it renders its own error message.
  useEffect(() => {
    const field = form.current?.querySelector('[name="password"]');
    if (!rejected || !field) return;
    field.setAttribute("aria-invalid", "true");
    field.setAttribute("aria-describedby", errorId);
    return () => {
      // A field error rendered since then owns these attributes.
      if (field.getAttribute("aria-describedby") !== errorId) return;
      field.removeAttribute("aria-invalid");
      field.removeAttribute("aria-describedby");
    };
  }, [rejected, errorId]);

  useEffect(() => {
    if (status.kind === "created") focusHeading();
    if (status.kind === "error" && status.code === "INVALID_CREDENTIALS") {
      form.current?.querySelector<HTMLInputElement>('[name="password"]')?.focus();
    } else if ((status.kind === "error" || status.kind === "offline") && document.activeElement === document.body) {
      // Disabling the controls while loading drops focus.
      focused.current?.focus();
    }
  }, [status]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;
    if (!isSignUp) setPop(true);
    const invalid = validate();
    const firstInvalid = fields.find((field) => invalid[field]);
    setSubmitted(true);
    setRejected(false);
    if (firstInvalid) {
      setStatus({ kind: "idle" });
      event.currentTarget.querySelector<HTMLInputElement>(`[name="${firstInvalid}"]`)?.focus();
      return;
    }

    focused.current = document.activeElement as HTMLElement;
    setStatus({ kind: "loading" });
    const address = email.trim();
    let created = false;
    try {
      if (isSignUp) {
        await signUp({ name: name.trim(), email: address, password, role: role!, dateOfBirth });
        created = true;
      }
      await signIn(address, password);
      if (linkRequired) {
        const target = takeGoogleReturnTo(returnTo === undefined ? undefined : destination);
        router.replace(`/settings/account?next=${encodeURIComponent(target)}`);
      } else router.replace(destination);
    } catch (error) {
      if (created) return setStatus({ kind: "created" });
      const code = error instanceof AuthError ? error.code : "UNKNOWN";
      if (code === "INVALID_CREDENTIALS") {
        setPassword("");
        setPasswordVisible(false);
        setSubmitted(false);
        setRejected(true);
      }
      // fetch rejects with a TypeError when the request never reaches the server.
      setStatus(error instanceof TypeError ? { kind: "offline" } : { kind: "error", code });
    }
  }

  if (!isSignUp) return <div className={styles.page}>
    <SignInRally>
      <div className={styles.brand}>
        <span className={styles["emblem-tile"]}><Logo variant="emblem" size="lg" /></span>
        <span className={styles.wordmark}>courtside</span>
      </div>
      <h1>{text.title}</h1>
      <p className={styles.lede}>{text.body}</p>
      <ErrorAlert id={errorId} message={errorMessage ?? googleErrorMessage} />
      <div role="status" style={visuallyHidden}>{loading && text.busy}</div>
      <form ref={form} noValidate method="post" onSubmit={onSubmit}>
        <div className={`${styles.field} ${errors.email ? styles.invalid : ""}`}>
          <label htmlFor={`${errorId}-email`}>Email</label>
          <div className={styles.control}>
            <input id={`${errorId}-email`} name="email" type="email" autoComplete="username" required disabled={disabled}
              value={email} onChange={(event) => setEmail(event.target.value)}
              aria-invalid={!!errors.email || undefined} aria-describedby={errors.email ? `${errorId}-email-error` : undefined} />
          </div>
          {errors.email && <p role="alert" className={styles.error} id={`${errorId}-email-error`}>{errors.email}</p>}
        </div>
        <div className={`${styles.field} ${errors.password || rejected ? styles.invalid : ""}`}>
          <label htmlFor={`${errorId}-password`}>Password</label>
          <div className={styles.control} onFocus={() => setPasswordFocused(true)}
            onBlur={(event) => {
              if (event.currentTarget.contains(event.relatedTarget)) return;
              setPasswordFocused(false);
              setPasswordVisible(false);
            }}>
            <input id={`${errorId}-password`} name="password" type={passwordVisible ? "text" : "password"}
              autoComplete="current-password" autoCapitalize="off" spellCheck={false} required disabled={disabled}
              value={password} onFocus={() => setPasswordVisible(false)}
              onChange={(event) => { setPassword(event.target.value); setRejected(false); }}
              aria-invalid={!!errors.password || undefined} aria-describedby={errors.password ? `${errorId}-password-error` : undefined} />
            <button className={styles.toggle} type="button" disabled={disabled} aria-controls={`${errorId}-password`}
              aria-label={passwordVisible ? "Hide typed characters" : "Show typed characters"}
              onMouseDown={(event) => { if (passwordFocused) event.preventDefault(); }}
              onClick={() => setPasswordVisible(!passwordVisible)}>{passwordVisible ? "Hide" : "Show"}</button>
          </div>
          {errors.password && <p role="alert" className={styles.error} id={`${errorId}-password-error`}>{errors.password}</p>}
        </div>
        <button type="submit" disabled={disabled} className={`${styles.submit} ${pop ? styles.pop : ""}`}
          onAnimationEnd={() => setPop(false)}>
          {loading ? `${text.busy}…` : linkRequired ? "Sign in to link Google" : status.kind === "offline" ? "Try again" : "Ace it"}
        </button>
      </form>
      <div className={styles.divider}>or</div>
      <button type="button" className={styles.google} onClick={continueWithGoogle}>
        <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true">
          <path fill="#EA4335" d="M24 9.5c3.5 0 6.7 1.2 9.2 3.6l6.9-6.9C35.9 2.4 30.5 0 24 0 14.6 0 6.5 5.4 2.6 13.2l8 6.2C12.4 13.7 17.7 9.5 24 9.5z"/>
          <path fill="#4285F4" d="M47 24.6c0-1.6-.2-3.1-.4-4.6H24v9h12.9c-.6 3-2.3 5.5-4.8 7.2l7.7 6c4.5-4.2 7.2-10.4 7.2-17.6z"/>
          <path fill="#FBBC05" d="M10.5 28.6A14.5 14.5 0 0 1 9.7 24c0-1.6.3-3.1.8-4.6l-8-6.2A24 24 0 0 0 0 24c0 3.9.9 7.5 2.6 10.8z"/>
          <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.2 1.5-4.9 2.3-8.2 2.3-6.3 0-11.6-4.2-13.5-9.9l-8 6.2C6.5 42.6 14.6 48 24 48z"/>
        </svg>
        Continue with Google
      </button>
      <div className={styles.foot}>{text.prompt} <Link className={styles.link} href={alternateAuthHref}>{text.linkLabel}</Link></div>
    </SignInRally>
  </div>;

  return (
    <Screen title={text.title} body={text.body}>
      <Card>
        <div style={{ display: "grid", gap: spacing.lg }}>
          <ErrorAlert id={errorId} message={errorMessage} />
          <div role="status" style={status.kind === "created" ? undefined : visuallyHidden}>
            {loading && text.busy}
            {status.kind === "created" && <Alert variant="success">Your account was created. Sign in to continue.</Alert>}
          </div>
          {status.kind !== "created" && (
            <form ref={form} noValidate method="post" onSubmit={onSubmit} style={{ display: "grid", gap: spacing.lg }}>
              {isSignUp && (
                <Input label="Name" name="name" required disabled={disabled}
                  value={name} onChangeText={setName} error={errors.name} />
              )}
              <Input label="Email" name="email" type="email" required disabled={disabled}
                value={email} onChangeText={setEmail} error={errors.email} />
              <Input label="Password" name="password" type="password" required disabled={disabled}
                helperText={isSignUp ? "Use 12 to 128 characters." : undefined}
                value={password} onChangeText={(value) => { setPassword(value); setRejected(false); }} error={errors.password} />
              {isSignUp && (
                <>
                  <DateField label="Date of birth" name="dateOfBirth" disabled={disabled}
                    value={dateOfBirth} onChangeText={setDateOfBirth} error={errors.dateOfBirth} />
                  <fieldset disabled={disabled} aria-describedby={errors.role ? "role-error" : undefined}
                    style={{ display: "flex", flexWrap: "wrap", columnGap: spacing.xl, border: 0, margin: 0, padding: 0, minWidth: 0 }}>
                    <legend style={{ ...textSize("label"), padding: 0 }}>How will you use Courtside?<span aria-hidden="true"> *</span></legend>
                    {roles.map(({ value, label }) => (
                      <label key={value} style={{ display: "inline-flex", alignItems: "center", gap: spacing.sm, minHeight: minTouchTarget }}>
                        <input type="radio" name="role" value={value} required checked={role === value}
                          onChange={() => setRole(value)} style={{ accentColor: theme.primary, margin: 0 }} />
                        <Text>{label}</Text>
                      </label>
                    ))}
                    {errors.role && (
                      <span id="role-error" role="alert" style={{ ...textSize("caption"), flexBasis: "100%", color: theme.error }}>
                        {errors.role}
                      </span>
                    )}
                  </fieldset>
                </>
              )}
              <Button type="submit" size="lg" loading={loading} disabled={!hydrated}>
                {loading ? text.busy : status.kind === "offline" ? "Try again" : text.submit}
              </Button>
            </form>
          )}
          {status.kind !== "created" && (
            <Button variant="secondary" onPress={continueWithGoogle}>Continue with Google</Button>
          )}
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: spacing.sm }}>
            <Text>{text.prompt}</Text>
            <Link href={alternateAuthHref} style={{ display: "inline-flex", alignItems: "center", minHeight: minTouchTarget, color: theme.text }}>
              {text.linkLabel}
            </Link>
          </div>
        </div>
      </Card>
    </Screen>
  );
}
