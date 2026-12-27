import { useCallback, useRef, useState } from "react";
import { View, type TextInput } from "react-native";
import { Badge, Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { createActivitySession, getActivitySession, listActivitySessions, type CreateActivitySessionInput } from "../api/sessions";
import { ApiError } from "../api/client";
import { AuthInput } from "./AuthInput";
import type { FeedRoute } from "./FeedScreen";
import { RouteHeading } from "./RouteHeading";
import { PageActions, SocialColumns, SocialError, SocialForm, SocialLoading, SocialPageItemTitle, WriteIssue, socialDate } from "./SocialControls";
import { useSocialDetail, useSocialPage, useSocialWrite, type Announce, type SessionExpired } from "./social-request";

const privateSession = "Only you can see this session.";

function duration(startsAt: string, endsAt: string) {
  const seconds = Math.floor((Date.parse(endsAt) - Date.parse(startsAt)) / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return [hours ? `${hours} h` : "", minutes ? `${minutes} min` : "", remainder || seconds === 0 ? `${remainder} s` : ""].filter(Boolean).join(" ");
}

export function SessionsScreen({ token, route, go, announce, onSessionExpired }: {
  token: string; route: FeedRoute; go: (route: FeedRoute) => void; announce: Announce; onSessionExpired: SessionExpired;
}) {
  const [savedId, setSavedId] = useState<string>();
  const [showSaved, setShowSaved] = useState(false);
  const load = useCallback((cursor?: string) => listActivitySessions(token, { cursor }), [token]);
  const sessions = useSocialPage(load, onSessionExpired,
    (count) => announce(`${count} more ${count === 1 ? "session" : "sessions"} loaded.`));
  const showList = route.name === "sessions";

  return (
    <View style={{ gap: spacing.lg }}>
      <View style={{ display: showList ? "flex" : "none", gap: spacing.lg }}>
        {showList && <RouteHeading>Sessions</RouteHeading>}
        <SocialColumns aside={
          <View style={{ gap: spacing.sm }}>
            <Button variant="ghost" onPress={() => go({ name: "feed" })}>Back to Feed</Button>
            <Button onPress={() => { setShowSaved(false); go({ name: "log-session" }); }}>Log a session</Button>
          </View>
        }>
          <View style={{ gap: spacing.lg }}>
            <SocialLoading active={showList && !sessions.page && sessions.busy} message="Loading sessions…" />
            {sessions.page?.items.length === 0 && <Text>No sessions yet.</Text>}
            {sessions.page?.items.map((session) => (
              <Card key={session.id}>
                <View style={{ gap: spacing.sm }}>
                  <SocialPageItemTitle focus={sessions.finalPageFocusId === session.id}>{socialDate(session.startsAt)}</SocialPageItemTitle>
                  <Text variant="metric">{duration(session.startsAt, session.endsAt)}</Text>
                  <Button variant="ghost" accessibilityLabel={`View session from ${socialDate(session.startsAt)}`}
                    onPress={() => go({ name: "session", id: session.id })}>View session</Button>
                </View>
              </Card>
            ))}
            <PageActions {...sessions} hasPage={!!sessions.page} hasMore={!!sessions.page?.nextCursor} loading="Loading sessions…" />
          </View>
        </SocialColumns>
      </View>
      {route.name === "log-session" && <LogSessionForm token={token} onSessionExpired={onSessionExpired}
        onBack={() => go({ name: "sessions" })} onSaved={(session) => {
          sessions.reload();
          setSavedId(session.id);
          setShowSaved(true);
          announce("Session saved.");
          go({ name: "session", id: session.id });
        }} />}
      {route.name === "session" && <SessionDetail key={route.id} id={route.id} token={token}
        saved={showSaved && savedId === route.id} onSessionExpired={onSessionExpired}
        onBack={() => { setShowSaved(false); go({ name: "sessions" }); }} />}
    </View>
  );
}

type Field = keyof CreateActivitySessionInput;
type Fields = Record<Field, string>;
const fieldOrder: Field[] = ["startsAt", "endsAt", "distanceMeters", "caloriesBurned"];
const fieldLabels: Fields = {
  startsAt: "Start date and time", endsAt: "End date and time", distanceMeters: "Distance (m)", caloriesBurned: "Calories burned (kcal)",
};

function localDateTime(value: string) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(value.trim());
  if (!parts) return undefined;
  const [, year, month, day, hours, minutes] = parts.map(Number);
  const date = new Date(year, month - 1, day, hours, minutes);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day
    || date.getHours() !== hours || date.getMinutes() !== minutes) return undefined;
  return date;
}

function optionalInteger(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return /^\d+$/.test(trimmed) && Number.isSafeInteger(Number(trimmed)) ? Number(trimmed) : NaN;
}

function validate(fields: Fields) {
  const startsAt = localDateTime(fields.startsAt);
  const endsAt = localDateTime(fields.endsAt);
  const distanceMeters = optionalInteger(fields.distanceMeters);
  const caloriesBurned = optionalInteger(fields.caloriesBurned);
  const errors: Partial<Fields> = {};
  if (!startsAt) errors.startsAt = "Enter a valid start in YYYY-MM-DD HH:mm format.";
  if (!endsAt) errors.endsAt = "Enter a valid end in YYYY-MM-DD HH:mm format.";
  else if (startsAt && endsAt <= startsAt) errors.endsAt = "End date and time must be after the start.";
  if (Number.isNaN(distanceMeters)) errors.distanceMeters = "Enter a whole number of meters, 0 or more.";
  if (Number.isNaN(caloriesBurned)) errors.caloriesBurned = "Enter a whole number of kcal, 0 or more.";
  const body = startsAt && endsAt ? {
    startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(),
    ...(distanceMeters === undefined ? {} : { distanceMeters }),
    ...(caloriesBurned === undefined ? {} : { caloriesBurned }),
  } : undefined;
  return { body, errors };
}

export function LogSessionForm({ token, onSessionExpired, onSaved, onBack }: {
  token: string; onSessionExpired: SessionExpired; onBack: () => void;
  onSaved: (session: Awaited<ReturnType<typeof createActivitySession>>) => void;
}) {
  const [fields, setFields] = useState<Fields>({ startsAt: "", endsAt: "", distanceMeters: "", caloriesBurned: "" });
  const [errors, setErrors] = useState<Partial<Fields>>({});
  const inputs = useRef<Partial<Record<Field, TextInput>>>({});
  const write = useSocialWrite(onSessionExpired);
  const { body, errors: validation } = validate(fields);
  const fingerprint = JSON.stringify(body ?? fields);
  const blocked = write.blocked(fingerprint);
  const issue = write.issue?.code === "CONSENT_REQUIRED"
    ? { ...write.issue, message: "Distance and calories require activity health consent. Clear those fields to save without them." }
    : write.issue;
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  function save() {
    setErrors(validation);
    const invalid = fieldOrder.find((name) => validation[name]);
    if (invalid) {
      inputs.current[invalid]?.focus();
      return;
    }
    if (!body) return;
    void write.submit(fingerprint, async (key) => onSaved(await createActivitySession(token, body, key)), (cause) => {
      if (!(cause instanceof ApiError) || cause.code !== "VALIDATION_ERROR") return false;
      const received = cause.details.fieldErrors;
      if (!received || typeof received !== "object") return false;
      const invalidFields = fieldOrder.filter((name) => Object.hasOwn(received, name));
      if (!invalidFields.length) return false;
      setErrors(Object.fromEntries(invalidFields.map((name) => [name, `Check ${fieldLabels[name].toLowerCase()} and try again.`])));
      requestAnimationFrame(() => inputs.current[invalidFields[0]]?.focus());
      return true;
    });
  }

  return (
    <SocialForm>
      <RouteHeading>Log a session</RouteHeading>
      <Button variant="ghost" disabled={write.busy} onPress={onBack}>Back to Sessions</Button>
      <Card>
        <View style={{ gap: spacing.md }}>
          <Text>{privateSession}</Text>
          <Text>Time zone: {timezone ?? "device local time"}</Text>
          {fieldOrder.map((name, index) => {
            const required = index < 2;
            return <AuthInput key={name} ref={(field) => { if (field) inputs.current[name] = field; }}
              label={fieldLabels[name]} required={required} disabled={write.busy} type={required ? "text" : "number"}
              helperText={required ? "YYYY-MM-DD HH:mm (24-hour time)" : "Optional"}
              value={fields[name]} error={errors[name]} onChangeText={(value) => {
                setFields((current) => ({ ...current, [name]: value }));
                setErrors((current) => ({ ...current, [name]: undefined }));
                write.clear();
              }} />;
          })}
          <WriteIssue issue={issue} blocked={blocked} onStartOver={write.startOver} />
          <Button loading={write.busy} disabled={write.limited || blocked} onPress={save}>
            {write.busy ? "Saving session" : "Save session"}
          </Button>
        </View>
      </Card>
    </SocialForm>
  );
}

export function SessionDetail({ token, id, saved, onSessionExpired, onBack }: {
  token: string; id: string; saved: boolean; onSessionExpired: SessionExpired; onBack: () => void;
}) {
  const load = useCallback(() => getActivitySession(token, id), [token, id]);
  const detail = useSocialDetail(load, onSessionExpired);
  const session = detail.item;
  return (
    <View style={{ gap: spacing.lg }}>
      <RouteHeading>Session details</RouteHeading>
      <Button variant="ghost" onPress={onBack}>Back to Sessions</Button>
      {saved && <Text>Session saved.</Text>}
      <SocialLoading active={detail.busy} message="Loading session…" />
      {detail.issue && <SocialError issue={detail.issue} />}
      {detail.issue && detail.issue.code !== "SESSION_NOT_FOUND" &&
        <Button variant="secondary" disabled={detail.limited} onPress={() => detail.refresh()}>Try again</Button>}
      {session && <SocialColumns aside={<Text>{privateSession}</Text>}>
        <Card>
          <View style={{ gap: spacing.lg }}>
            <Badge>Private</Badge>
            <View><Text variant="label">Start</Text><Text>{socialDate(session.startsAt)}</Text></View>
            <View><Text variant="label">End</Text><Text>{socialDate(session.endsAt)}</Text></View>
            <View><Text variant="label">Duration</Text><Text variant="metric">{duration(session.startsAt, session.endsAt)}</Text></View>
            <View><Text variant="label">Distance</Text>{session.distanceMeters === null
              ? <Text>Not recorded</Text> : <Text variant="metric">{session.distanceMeters.toLocaleString()} m</Text>}</View>
            <View><Text variant="label">Calories burned</Text>{session.caloriesBurned === null
              ? <Text>Not recorded</Text> : <Text variant="metric">{session.caloriesBurned.toLocaleString()} kcal</Text>}</View>
          </View>
        </Card>
      </SocialColumns>}
    </View>
  );
}
