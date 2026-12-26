import { useEffect, useState } from "react";
import { ApiError } from "../api/auth";

type Field = "name" | "email" | "password" | "role";
type FieldErrors = Partial<Record<Field, string>>;
const orderedFields: Field[] = ["name", "email", "password", "role"];
const invalidEmail = "Enter an email address, like name@example.com.";

export const passwordHelp = "Enter a password. It can't be blank.";
export const nameError = (value: string) => value.trim() ? undefined : "Enter your name.";
export const passwordError = (value: string) => value ? undefined : "Enter your password.";
export function emailError(email: string, form: "signup" | "login") {
  if (!email.trim()) return form === "login" ? "Enter your email." : invalidEmail;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return invalidEmail;
}

export function authErrorMessage(error: unknown) {
  if (error instanceof ApiError) {
    switch (error.code) {
      case "EMAIL_IN_USE":
        return "We couldn't create an account with that email. Try signing in or use another email.";
      case "INVALID_CREDENTIALS":
        return "Email or password is incorrect.";
      case "RATE_LIMITED":
        return "Too many attempts. Wait a few minutes and try again.";
      case "NETWORK_ERROR":
        return "You're offline. Check your connection and try again.";
      case "REQUEST_TIMEOUT":
        return "The request took too long. Try again.";
      case "INVALID_API_URL":
        return "Courtside can't connect with this API configuration.";
    }
  }
  return "Something went wrong. Try again.";
}

function validationFields(error: unknown, activeFields: Field[]): FieldErrors {
  if (!(error instanceof ApiError) || error.code !== "VALIDATION_ERROR") return {};
  const values = error.details.fieldErrors;
  if (!values || typeof values !== "object") return {};
  const messages = {
    name: "Check your name and try again.",
    email: invalidEmail,
    password: "Check your password and try again.",
    role: "Choose player or coach.",
  };
  return Object.fromEntries(activeFields.filter((key) => Object.hasOwn(values, key)).map((key) => [key, messages[key]]));
}

export function useAuthForm(focus: (field: Field) => void) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [fields, setFields] = useState<FieldErrors>({});
  const [validated, setValidated] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ field: Field }>();

  useEffect(() => {
    if (!loading && focusRequest) {
      focus(focusRequest.field);
      setFocusRequest(undefined);
    }
  }, [loading, focusRequest, focus]);

  function editField(name: Field, error?: string) {
    if (validated) setFields((current) => ({ ...current, [name]: error }));
  }

  async function submit(validation: FieldErrors, action: () => Promise<void>, onInvalidCredentials?: () => void) {
    if (loading) return;
    setValidated(true);
    setError(undefined);
    setFields(validation);
    const invalid = orderedFields.find((field) => validation[field]);
    if (invalid) {
      setFocusRequest({ field: invalid });
      return;
    }

    setLoading(true);
    try {
      await action();
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "INVALID_CREDENTIALS" && onInvalidCredentials) {
        onInvalidCredentials();
        setFocusRequest({ field: "password" });
      }
      const inline = validationFields(cause, orderedFields.filter((field) => Object.hasOwn(validation, field)));
      const invalidField = orderedFields.find((field) => inline[field]);
      if (invalidField) {
        setFields(inline);
        setFocusRequest({ field: invalidField });
      } else {
        setError(authErrorMessage(cause));
      }
    } finally {
      setLoading(false);
    }
  }

  return { loading, error, fields, editField, submit };
}
