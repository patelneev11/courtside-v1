"use client";

import { Alert, Button, Card, Input, Text, useTheme } from "@courtside/ui/web";
import { minTouchTarget, spacing, typeScale } from "@courtside/ui/tokens";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { AuthError, signIn, signUp, type Role } from "@/lib/auth";
import { focusHeading } from "@/lib/focus";
import { DateField } from "./DateField";
import { ErrorAlert, Screen, visuallyHidden } from "./Screen";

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

export function AuthForm({ mode }: { mode: keyof typeof copy }) {
  const theme = useTheme();
  const errorId = useId();
  const router = useRouter();
  const text = copy[mode];
  const isSignUp = mode === "sign-up";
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
      router.replace("/home");
    } catch (error) {
      if (created) return setStatus({ kind: "created" });
      const code = error instanceof AuthError ? error.code : "UNKNOWN";
      if (code === "INVALID_CREDENTIALS") {
        setPassword("");
        setSubmitted(false);
        setRejected(true);
      }
      // fetch rejects with a TypeError when the request never reaches the server.
      setStatus(error instanceof TypeError ? { kind: "offline" } : { kind: "error", code });
    }
  }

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
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: spacing.sm }}>
            <Text>{text.prompt}</Text>
            <Link href={text.href} style={{ display: "inline-flex", alignItems: "center", minHeight: minTouchTarget, color: theme.text }}>
              {text.linkLabel}
            </Link>
          </div>
        </div>
      </Card>
    </Screen>
  );
}
