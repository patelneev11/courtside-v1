import { useCallback, useState } from "react";
import { View } from "react-native";
import { Alert, Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { listBookings, listClasses, type Booking, type ClassSession } from "../api/bookings";
import { AuthInput } from "./AuthInput";
import type { BookingAttempt } from "./booking-attempt";
import { useBookingPage } from "./booking-discovery";
import { BookingFeedback } from "./BookingCheckout";
import { BookingDetails } from "./BookingStatus";
import { courtDate, courtTime, money } from "./court-format";
import { RouteHeading } from "./RouteHeading";

function SessionSummary({ session }: { session: ClassSession }) {
  return <>
    <Text variant="subheading">{session.name}</Text>
    <Text>{courtDate(session.startsAt, session.timezone)} · {courtTime(session.startsAt, session.timezone)}–{courtTime(session.endsAt, session.timezone)}</Text>
    <Text>{money(session.priceCents, session.currency)}</Text>
  </>;
}

export function ClassDiscovery({ token, canBook, attempt, onSeePlans, onCoach, onBooking, bookingRevision }: {
  token: string; canBook: boolean; attempt: BookingAttempt; onSeePlans: () => void;
  onCoach: (id: string) => void; onBooking: (booking: Booking) => void; bookingRevision: number;
}) {
  const [selection, setSelection] = useState<ClassSession>();
  const [code, setCode] = useState("");
  const list = useBookingPage(useCallback((cursor?: string) => listClasses(token, { cursor }), [token]));
  const history = useBookingPage(useCallback((cursor?: string) => canBook ? listBookings(token, { cursor })
    : Promise.resolve({ items: [], nextCursor: null }), [canBook, token]), bookingRevision);
  const classes = history.page?.items.filter((item) => item.item.kind === "class");
  const locked = attempt.error?.code === "ENTITLEMENT_REQUIRED";
  const blocked = !!attempt.pending || !!attempt.retryAt;
  function back() { attempt.clearError(); setSelection(undefined); }
  return (
    <View style={{ gap: spacing.md }}>
      {selection ? <>
        <RouteHeading>Class details</RouteHeading>
        <SessionSummary session={selection} />
        <Button variant="secondary" disabled={attempt.busy} onPress={() => onCoach(selection.coachUserId)}>View coach profile</Button>
        {canBook && <Button loading={attempt.busy} disabled={blocked || locked} onPress={() => {
          void attempt.submit({ kind: "class", classId: selection.id });
        }}>Join class</Button>}
        <BookingFeedback attempt={attempt} kind="class" onSeePlans={onSeePlans} onBack={back} />
        {!attempt.error && <Button variant="ghost" disabled={attempt.busy} onPress={back}>Back to classes</Button>}
      </> : <>
        {canBook ? <Card>
          <View style={{ gap: spacing.sm }}>
            <AuthInput label="Class code" value={code} autoCapitalize="none" autoCorrect={false}
              disabled={attempt.busy || !!attempt.pending} onChangeText={(value) => { setCode(value); attempt.clearError(); }}
              helperText="This starts a class booking if there's a spot. If payment is required, you'll review the total before paying." />
            <Button loading={attempt.busy} disabled={!code.trim() || blocked || locked} onPress={() => {
              void attempt.submit({ kind: "code", code: code.trim() });
            }}>{attempt.busy ? "Joining class" : "Join with code"}</Button>
            <BookingFeedback attempt={attempt} kind="code" onSeePlans={onSeePlans} onBack={back} />
          </View>
        </Card> : <Alert variant="info">This booking is only available to player accounts.</Alert>}
        {canBook && <>
          <Text variant="heading">Your classes</Text>
          {history.error ? <><Alert variant="error">We couldn't load your bookings. Try again.</Alert><Button onPress={history.retry}>Retry your classes</Button></>
            : !classes ? <Text>Loading your classes…</Text> : !classes.length && <Text>You haven't joined a class. Enter the code from your coach.</Text>}
          {classes?.map((booking) => <View key={booking.id} style={{ gap: spacing.sm }}>
            <BookingDetails booking={booking} />
            <Button variant="secondary" accessibilityLabel={`View details, booking ${booking.id}`} disabled={attempt.busy}
              onPress={() => onBooking(booking)}>View details</Button>
          </View>)}
          {history.page?.nextCursor && <Button loading={history.busy} onPress={() => { void history.more(); }}>More bookings</Button>}
        </>}
        <Text variant="heading">Available classes</Text>
        {list.error ? <><Alert variant="error">We couldn't load classes. Try again.</Alert><Button onPress={list.retry}>Retry classes</Button></>
          : !list.page ? <Text>Loading classes…</Text> : !list.page.items.length && <Text>No classes are available right now.</Text>}
        {list.page?.items.map((session) => <Card key={session.id}>
          <View style={{ gap: spacing.sm }}>
            <SessionSummary session={session} />
            <Button variant="secondary" accessibilityLabel={`View class, ${session.name}`} disabled={attempt.busy || !!attempt.pending}
              onPress={() => { attempt.clearError(); setSelection(session); }}>View class</Button>
          </View>
        </Card>)}
        {list.page?.nextCursor && <Button loading={list.busy} onPress={() => { void list.more(); }}>More classes</Button>}
      </>}
    </View>
  );
}
