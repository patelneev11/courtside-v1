import { useEffect, useRef, useState } from "react";
import { ApiError } from "../api/auth";

type Field = "name" | "email" | "password" | "dateOfBirth";
type FieldErrors = Partial<Record<Field, string>>;
const orderedFields: Field[] = ["name", "email", "password", "dateOfBirth"];
const invalidEmail = "Enter an email address, like name@example.com.";

export const passwordHelp = "Use 12–128 characters.";
export const birthDateHelp = "We use your date of birth to check age eligibility.";
export const ageIneligibleMessage = "You must be at least 13 to create a Courtside account.";
export function passwordError(value: string, form: "signup" | "login") {
  if (!value) return "Enter your password.";
  const length = [...value].length;
  if (form === "signup" && (length < 12 || length > 128)) return passwordHelp;
  if (length > 128) return "Use at most 128 characters.";
}

export function birthDateError(value: string) {
  if (!value) return "Enter your date of birth.";
  if (/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(value + "T00:00:00Z");
    if (!Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value) {
      const today = new Date();
      const todayLocal = [today.getFullYear(), today.getMonth() + 1, today.getDate()]
        .map((part) => String(part).padStart(2, "0")).join("-");
      return value > todayLocal ? "Date of birth can't be in the future." : undefined;
    }
  }
  return "Enter a valid month, day and four-digit year.";
}
/** UTC preflight of the server's age gate. The server stays authoritative. */
export function ageDenial(dateOfBirth: string, role: "player" | "coach", now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const age = Number(today.slice(0, 4)) - Number(dateOfBirth.slice(0, 4)) - (today.slice(5) < dateOfBirth.slice(5) ? 1 : 0);
  if (age < 13) return "AGE_INELIGIBLE";
  if (age < 18 && role === "coach") return "ROLE_INELIGIBLE";
}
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
      case "AGE_INELIGIBLE":
        return ageIneligibleMessage;
      case "ROLE_INELIGIBLE":
        return "You must be at least 18 to create a coach account.";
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
    dateOfBirth: "Check your date of birth and try again.",
  };
  return Object.fromEntries(activeFields.filter((key) => Object.hasOwn(values, key)).map((key) => [key, messages[key]]));
}

export function useAuthForm(focus: (field: Field) => void) {
  const submitting = useRef(false);
  const [loading, setLoading] = useState(false);
  const [formError, setFormError] = useState<{ message: string; code?: string }>();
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
    if (submitting.current) return;
    setValidated(true);
    setFormError(undefined);
    setFields(validation);
    const invalid = orderedFields.find((field) => validation[field]);
    if (invalid) {
      setFocusRequest({ field: invalid });
      return;
    }

    submitting.current = true;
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
        setFormError({ message: authErrorMessage(cause), code: cause instanceof ApiError ? cause.code : undefined });
      }
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  }

  return {
    loading, error: formError?.message, errorCode: formError?.code, fields, editField, submit,
    clearError: () => setFormError(undefined),
  };
}
