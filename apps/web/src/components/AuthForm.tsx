"use client";

import { Alert, Button, Card, Input, ScreenContainer, Text, useTheme } from "@courtside/ui/web";
import { minTouchTarget, spacing } from "@courtside/ui/tokens";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { AuthError, createAccount, signIn } from "@/lib/auth";

const copy = {
  "sign-up": {
    title: "Create your account",
    submit: "Create account",
    pending: "Creating your account",
    prompt: "Already have an account?",
    linkLabel: "Sign in",
    href: "/sign-in",
  },
  "sign-in": {
    title: "Sign in",
    submit: "Sign in",
    pending: "Signing you in",
    prompt: "New to Courtside?",
    linkLabel: "Create an account",
    href: "/sign-up",
  },
};

const errorMessages: Record<string, string> = {
  CredentialsSignin: "Email or password is incorrect.",
  email_taken: "An account with this email already exists. Sign in instead.",
  validation_error: "Check your email and password, then try again.",
  rate_limited: "Too many attempts. Wait a few minutes, then try again.",
};

type Status =
  | { kind: "idle" | "loading" }
  | { kind: "error"; message: string }
  | { kind: "success"; message: string; signedIn: boolean };

export function AuthForm({ mode }: { mode: keyof typeof copy }) {
  const theme = useTheme();
  const text = copy[mode];
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const loading = status.kind === "loading";

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;
    const address = email.trim();
    const invalid = {
      email: !address ? "Enter your email." : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) ? undefined : "Enter a valid email address.",
      password: password ? undefined : "Enter your password.",
    };
    setErrors(invalid);
    if (invalid.email || invalid.password) {
      setStatus({ kind: "idle" });
      const field = event.currentTarget.elements.namedItem(invalid.email ? "email" : "password");
      (field as HTMLInputElement).focus();
      return;
    }

    setStatus({ kind: "loading" });
    let created = false;
    try {
      if (mode === "sign-up") {
        await createAccount(address, password);
        created = true;
      }
      await signIn(address, password);
      setStatus({ kind: "success", signedIn: true, message: created ? "Your account is ready and you’re signed in." : "You’re signed in." });
    } catch (error) {
      if (created) {
        setStatus({ kind: "success", signedIn: false, message: "Your account was created. Sign in to continue." });
        return;
      }
      setStatus({
        kind: "error",
        message: (error instanceof AuthError && errorMessages[error.code]) || "Something went wrong. Please try again.",
      });
    }
  }

  return (
    <ScreenContainer>
      <div style={{ display: "grid", gap: spacing.lg, width: "100%", maxWidth: "28rem", margin: "0 auto", paddingBlock: spacing.xxl }}>
        <Text variant="label">Courtside</Text>
        <Card>
          <div style={{ display: "grid", gap: spacing.lg }}>
            <Text variant="display">{text.title}</Text>
            {status.kind === "error" && <Alert variant="error">{status.message}</Alert>}
            {status.kind === "success" ? (
              <Alert variant="success">{status.message}</Alert>
            ) : (
              <form noValidate method="post" onSubmit={onSubmit} style={{ display: "grid", gap: spacing.lg }}>
                <Input label="Email" name="email" type="email" required disabled={loading}
                  value={email} onChangeText={setEmail} error={errors.email} />
                <Input label="Password" name="password" type="password" required disabled={loading}
                  value={password} onChangeText={setPassword} error={errors.password} />
                <Button type="submit" size="lg" loading={loading}>{text.submit}</Button>
                {loading && <Alert>{text.pending}…</Alert>}
              </form>
            )}
            {!(status.kind === "success" && status.signedIn) && (
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: spacing.sm }}>
                <Text>{text.prompt}</Text>
                <Link href={text.href} style={{ display: "inline-flex", alignItems: "center", minHeight: minTouchTarget, color: theme.text }}>
                  {text.linkLabel}
                </Link>
              </div>
            )}
          </div>
        </Card>
      </div>
    </ScreenContainer>
  );
}
