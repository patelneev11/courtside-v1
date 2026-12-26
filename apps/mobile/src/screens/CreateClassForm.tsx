import { useRef, useState } from "react";
import { Platform, View, type TextInput } from "react-native";
import { Alert, Button, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { ApiError } from "../api/client";
import { createCoachClass, type CreatedCoachClass } from "../api/coach";
import { AuthInput } from "./AuthInput";
import { bookingKey } from "./booking-attempt";
import { classFields, emptyClass, parseClass, type ClassDraft, type ClassErrors } from "./class-form";
import { clockTime, errorCode, Failure, retryTime, Status, supportText, useCooldown } from "./controls";
import { Choices } from "./ProfileForm";

const visibilities = [["invite_only", "Invite only"], ["discoverable", "Discoverable"]] as const;

function formError(cause: unknown) {
  switch (errorCode(cause)) {
    case "VALIDATION_ERROR": return "Check the class details. The venue must be a public tennis facility.";
    case "CONNECT_ONBOARDING_REQUIRED": return "Set up payouts before creating a paid class. Your draft is saved.";
    case "BOOKING_PROVIDER_UNAVAILABLE": return "Payment setup is unavailable. Your draft is saved. Try again later.";
    case "RATE_LIMITED": return "Too many requests. Try again later.";
    case "NETWORK_ERROR": case "REQUEST_TIMEOUT": return "We couldn't confirm the class was created. Try again; it won't be created twice.";
    case "IDEMPOTENCY_IN_PROGRESS": return "Your class is still being created. Try again shortly.";
    case "IDEMPOTENCY_CONFLICT": return "We couldn't confirm your earlier attempt. Check your classes before creating another.";
    default: return "We couldn't create the class. Try again.";
  }
}

export function CreateClassForm({ token, onCreated, onCancel, onSetUpPayouts, onIneligible }: {
  token: string; onCreated: (created: CreatedCoachClass) => void; onCancel: () => void;
  onSetUpPayouts: () => void; onIneligible: () => void;
}) {
  const [draft, setDraft] = useState<ClassDraft>(() => ({ ...emptyClass, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? "" }));
  const [errors, setErrors] = useState<ClassErrors>({});
  const [failure, setFailure] = useState<{ code?: string; message: string; retryAt?: number }>();
  const [busy, setBusy] = useState(false);
  const inputs = useRef<Partial<Record<keyof ClassDraft, TextInput | null>>>({});
  const attempt = useRef<{ body: string; key: string }>(undefined);
  const waiting = useCooldown(failure?.retryAt);

  function set<K extends keyof ClassDraft>(key: K, value: ClassDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  }

  function showErrors(next: ClassErrors) {
    setErrors(next);
    const first = classFields.find((key) => next[key]);
    if (first) inputs.current[first]?.focus();
  }

  async function submit() {
    if (busy || waiting) return;
    setFailure(undefined);
    const { errors: invalid, input } = parseClass(draft);
    showErrors(invalid);
    if (!input) return;
    const body = JSON.stringify(input);
    if (attempt.current?.body !== body) attempt.current = { body, key: bookingKey() };
    setBusy(true);
    try {
      onCreated(await createCoachClass(token, input, attempt.current.key));
    } catch (cause) {
      const code = errorCode(cause);
      if (code === "AGE_INELIGIBLE" || code === "MINOR_COACH_CLASS_RESTRICTED") {
        onIneligible();
        return;
      }
      setFailure({ code, message: formError(cause) + supportText(cause), retryAt: retryTime(cause) });
      if (code === "VALIDATION_ERROR" && cause instanceof ApiError) {
        showErrors(Object.fromEntries(classFields.filter((key) => key in cause.details)
          .map((key) => [key, "Check this field."])) as ClassErrors);
      }
    } finally {
      setBusy(false);
    }
  }

  function field(key: Exclude<keyof ClassDraft, "visibility">, label: string, helperText?: string, type?: "number" | "decimal") {
    return <AuthInput ref={(view) => { inputs.current[key] = view; }} label={label} required value={draft[key]} type={type}
      helperText={helperText} error={errors[key]} disabled={busy} autoCorrect={false}
      onChangeText={(value) => set(key, value)} />;
  }

  return (
    <View style={{ gap: spacing.md }}>
      <Alert variant="info">Sandbox classes are a single in-person session. Creating one doesn't reserve a court.</Alert>
      {field("name", "Class name")}
      {field("date", "Date", "YYYY-MM-DD")}
      {field("start", "Start time", "24-hour, HH:MM")}
      {field("end", "End time", "24-hour, HH:MM")}
      {field("timezone", "Time zone", Platform.OS === "web" ? "For example America/New_York" : "IANA name, for example America/New_York")}
      {field("currency", "Currency", "3-letter code")}
      {field("price", "Price", "Enter 0 for a free class. Paid classes need payout setup.", "decimal")}
      {field("capacity", "Capacity", undefined, "number")}
      <Text variant="heading">Venue</Text>
      <Text>Use a public tennis facility, never a home or private address.</Text>
      {field("venueName", "Venue name")}
      {field("venueAddress", "Street address")}
      {field("venueCity", "City")}
      {field("venueState", "State")}
      <Choices label="Visibility" choices={visibilities} value={draft.visibility} disabled={busy}
        onChange={(value) => set("visibility", value)} />
      <Text variant="caption">{draft.visibility === "discoverable"
        ? "Listed for players. Needs an eligible public coach profile."
        : "Players join with a private code. A code doesn't reserve a seat."}</Text>
      <Failure message={failure?.message}>
        {failure?.code === "CONNECT_ONBOARDING_REQUIRED" && <Button variant="secondary" onPress={onSetUpPayouts}>Set up payouts</Button>}
      </Failure>
      {waiting && failure?.retryAt && <Text>You can try again after {clockTime(failure.retryAt)}.</Text>}
      <Status message={busy ? "Creating class" : undefined} />
      <Button loading={busy} disabled={waiting} onPress={() => { void submit(); }}>{busy ? "Creating class" : "Create class"}</Button>
      <Button variant="ghost" disabled={busy} onPress={onCancel}>Cancel</Button>
    </View>
  );
}
