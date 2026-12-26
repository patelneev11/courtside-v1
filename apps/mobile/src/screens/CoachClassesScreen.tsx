import { useCallback, useState } from "react";
import { Platform, View } from "react-native";
import * as ReactNative from "react-native";
import { Alert, Badge, Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { listClassRoster, listMyClasses, type CoachClass, type CreatedCoachClass } from "../api/coach";
import { useBookingPage } from "./booking-discovery";
import { errorCode, Failure, Status } from "./controls";
import { courtDate, courtTime, money } from "./court-format";
import { CreateClassForm } from "./CreateClassForm";
import { RouteHeading } from "./RouteHeading";

const privateMessage = "Coach classes are available only to eligible adult coaches.";
const visibilityNames = { invite_only: "Invite only", discoverable: "Discoverable" };
const ineligible = (code?: string) => code === "AGE_INELIGIBLE" || code === "MINOR_COACH_CLASS_RESTRICTED";

const zoneName = (date: string, timezone: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeZoneName: "short" }).formatToParts(new Date(date))
    .find((part) => part.type === "timeZoneName")?.value ?? timezone;

async function copyText(text: string) {
  if (Platform.OS === "web") await navigator.clipboard.writeText(text);
  // React Native's built-in clipboard; accessed lazily so its deprecation warning appears only on use.
  else ReactNative.Clipboard.setString(text);
}

function Session({ item: { session, visibility } }: { item: CoachClass }) {
  return <View style={{ gap: spacing.xs }}>
    <Text variant="subheading">{session.name}</Text>
    <Text>{courtDate(session.startsAt, session.timezone)} · {courtTime(session.startsAt, session.timezone)}–{courtTime(session.endsAt, session.timezone)} {zoneName(session.startsAt, session.timezone)}</Text>
    <Text variant="caption">{session.timezone}</Text>
    {session.venue && <Text>{[session.venue.name, session.venue.address, session.venue.city, session.venue.state].join(", ")}</Text>}
    <Text>{money(session.priceCents, session.currency)}</Text>
    <Badge>{visibilityNames[visibility]}</Badge>
  </View>;
}

function Roster({ token, item, onBack }: { token: string; item: CoachClass; onBack: () => void }) {
  const [code, setCode] = useState<string>();
  const list = useBookingPage(useCallback((cursor?: string) => listClassRoster(token, item.session.id, cursor).catch((cause) => {
    setCode(errorCode(cause));
    throw cause;
  }), [token, item.session.id]));
  const count = list.page?.items.length;
  return (
    <View style={{ gap: spacing.md }}>
      <RouteHeading>Class roster</RouteHeading>
      <Session item={item} />
      <Text variant="heading">Confirmed players</Text>
      <Status message={!list.page && !list.error ? "Loading roster…" : undefined} />
      {list.error && (code === "CLASS_NOT_FOUND" ? <Failure message="This class is unavailable." />
        : ineligible(code) ? <Alert variant="info">{privateMessage}</Alert>
          : <Failure message="We couldn't load the roster.">
            <Button variant="secondary" onPress={list.retry}>Retry roster</Button>
          </Failure>)}
      {count === 0 && <Text>No confirmed players yet.</Text>}
      {list.page?.items.map((entry, index) => <Card key={`${entry.enrolledAt}-${index}`}>
        <Text variant="subheading">{entry.displayName}</Text>
        <Text>Enrolled {new Date(entry.enrolledAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</Text>
      </Card>)}
      {list.page?.nextCursor && <Button variant="secondary" loading={list.busy} onPress={() => { void list.more(); }}>More players</Button>}
      <Button variant="ghost" onPress={onBack}>Back to classes</Button>
    </View>
  );
}

function Created({ created, onDone }: { created: CreatedCoachClass; onDone: () => void }) {
  const [copied, setCopied] = useState<string>();
  async function copy() {
    try {
      await copyText(created.joinCode!);
      setCopied("Code copied.");
    } catch {
      setCopied("We couldn't copy the code. Select it and copy it yourself.");
    }
  }
  return (
    <View style={{ gap: spacing.md }}>
      <RouteHeading>Class created</RouteHeading>
      <Alert variant="success">Class created.</Alert>
      <Session item={created} />
      <Text>Capacity: {created.capacity}</Text>
      {created.joinCode && <Card>
        <View style={{ gap: spacing.sm }}>
          <Text variant="heading">Private class code</Text>
          <ReactNative.Text selectable>
            <Text variant="subheading">{created.joinCode}</Text>
          </ReactNative.Text>
          <Text>Save it now. It won't be shown again.</Text>
          <Button variant="secondary" onPress={() => { void copy(); }}>Copy code</Button>
          <Status message={copied} />
        </View>
      </Card>}
      <Button onPress={onDone}>Done</Button>
    </View>
  );
}

export function CoachClassesScreen({ token, isMinor, onSetUpPayouts }: {
  token: string; isMinor: boolean; onSetUpPayouts: () => void;
}) {
  const [route, setRoute] = useState<"list" | "create" | "created">("list");
  const [selected, setSelected] = useState<CoachClass>();
  const [created, setCreated] = useState<CreatedCoachClass>();
  const [restricted, setRestricted] = useState(false);
  const [revision, setRevision] = useState(0);
  const [code, setCode] = useState<string>();
  const list = useBookingPage(useCallback((cursor?: string) => isMinor ? Promise.resolve({ items: [] as CoachClass[], nextCursor: null })
    : listMyClasses(token, cursor).catch((cause) => {
      setCode(errorCode(cause));
      throw cause;
    }), [token, isMinor]), revision);
  const blocked = isMinor || restricted || ineligible(code);

  if (blocked) return <View style={{ gap: spacing.md }}>
    <RouteHeading>Schedule and classes</RouteHeading>
    <Alert variant="info">{privateMessage}</Alert>
  </View>;
  if (selected) return <Roster token={token} item={selected} onBack={() => setSelected(undefined)} />;
  if (route === "created" && created) {
    return <Created created={created} onDone={() => { setCreated(undefined); setRoute("list"); }} />;
  }
  if (route === "create") return <View style={{ gap: spacing.md }}>
    <RouteHeading>Create class</RouteHeading>
    <CreateClassForm token={token} onCancel={() => setRoute("list")} onSetUpPayouts={onSetUpPayouts}
      onIneligible={() => setRestricted(true)}
      onCreated={(next) => { setCreated(next); setRoute("created"); setRevision((value) => value + 1); }} />
  </View>;

  return (
    <View style={{ gap: spacing.md }}>
      <RouteHeading>Schedule and classes</RouteHeading>
      <Status message={!list.page && !list.error ? "Loading classes…" : undefined} />
      {list.error && <Failure message="We couldn't load your classes.">
        <Button variant="secondary" onPress={() => { setCode(undefined); list.retry(); }}>Retry classes</Button>
      </Failure>}
      {list.page && !list.page.items.length && <Text>No classes yet.</Text>}
      {list.page?.items.map((item) => <Card key={item.session.id}>
        <View style={{ gap: spacing.sm }}>
          <Session item={item} />
          <Button variant="secondary" accessibilityLabel={`View roster for ${item.session.name}`}
            onPress={() => setSelected(item)}>View roster</Button>
        </View>
      </Card>)}
      {list.page?.nextCursor && <Button variant="secondary" loading={list.busy} onPress={() => { void list.more(); }}>More classes</Button>}
      <Button onPress={() => setRoute("create")}>Create class</Button>
    </View>
  );
}
