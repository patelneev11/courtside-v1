import { useState } from "react";
import { ApiError, type AuthSession, type FieldErrors } from "../api/auth";

export type AuthScreenProps = {
  onAuthenticated: (session: AuthSession) => void;
  onSwitch: () => void;
};

export function emailError(email: string) {
  if (!email) return "Enter your email address.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "Enter a valid email address.";
}

export function useAuthForm(onAuthenticated: AuthScreenProps["onAuthenticated"]) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [fields, setFields] = useState<FieldErrors>({});

  function fieldError(name: string) {
    const messages = fields[name];
    return Array.isArray(messages) ? messages.join(" ") : messages;
  }

  function editField(name: string) {
    setFields((current) => ({ ...current, [name]: undefined }));
  }

  async function submit(validation: FieldErrors, authenticate: () => Promise<AuthSession>) {
    if (loading) return;
    setError(undefined);
    setFields(validation);
    if (Object.values(validation).some(Boolean)) return;

    setLoading(true);
    try {
      onAuthenticated(await authenticate());
    } catch (cause) {
      setError(authErrorMessage(cause));
      if (cause instanceof ApiError) setFields(cause.fieldErrors);
    } finally {
      setLoading(false);
    }
  }

  return { loading, error, fieldError, editField, submit };
}

export function authErrorMessage(error: unknown) {
  return error instanceof ApiError ? error.message : "Something went wrong. Please try again.";
}
