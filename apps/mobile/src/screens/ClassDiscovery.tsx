import { useCallback, useState } from "react";
import { View } from "react-native";
import { Alert, Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { listBookings, listClasses, type Booking, type ClassSession } from "../api/bookings";
import { AuthInput } from "./AuthInput";
import { useBookingPage } from "./booking-discovery";
import { BookingDetails } from "./BookingStatus";
import { courtDate, courtTime, money, type BookingChoice } from "./court-format";
import { RouteHeading } from "./RouteHeading";
import { useStatusAnnouncement } from "./status-announcement";

function SessionSummary({ session }: { session: ClassSession }) {
  return <>
    <Text variant="subheading">{session.name}</Text>
    <Text>{courtDate(session.startsAt, session.timezone)} · {courtTime(session.startsAt, session.timezone)}–{courtTime(session.endsAt, session.timezone)}</Text>
    <Text>{money(session.priceCents, session.currency)}</Text>
  </>;
}

export function ClassDiscovery({ token, canBook, onSelect, onCoach, onBooking, bookingRevision }: {
  token: string; canBook: boolean; onSelect: (choice: BookingChoice) => void;
  onCoach: (id: string) => void; onBooking: (booking: Booking) => void; bookingRevision: number;
}) {
  const [selection, setSelection] = useState<ClassSession>();
  const [code, setCode] = useState("");
  const list = useBookingPage(useCallback((cursor?: string) => listClasses(token, { cursor }), [token]));
  const history = useBookingPage(useCallback((cursor?: string) => canBook ? listBookings(token, { cursor })
    : Promise.resolve({ items: [], nextCursor: null }), [canBook, token]), bookingRevision);
  const classes = history.page?.items.filter((item) => item.item.kind === "class");
  useStatusAnnouncement(!selection && list.page ? `${list.page.items.length} classes found` : undefined);
  return (
    <View style={{ gap: spacing.md }}>
      {selection ? <>
        <RouteHeading>Class details</RouteHeading>
        <SessionSummary session={selection} />
        <Button variant="secondary" onPress={() => onCoach(selection.coachUserId)}>View coach profile</Button>
        {canBook && <Button onPress={() => {
          onSelect({ item: { kind: "class", classId: selection.id }, title: selection.name, time: selection, quote: selection });
        }}>Join class</Button>}
        <Button variant="ghost" onPress={() => setSelection(undefined)}>Back to classes</Button>
      </> : <>
        {canBook ? <Card>
          <View style={{ gap: spacing.sm }}>
            <AuthInput label="Class code" value={code} autoCapitalize="characters" autoCorrect={false}
              onChangeText={setCode} />
            <Button disabled={!code.trim()} onPress={() => {
              onSelect({ item: { kind: "class-code", code: code.trim() }, title: "Class by invitation" });
            }}>Find class</Button>
          </View>
        </Card> : <Alert variant="info">This booking is only available to player accounts.</Alert>}
        {canBook && <>
          <Text variant="heading">Your classes</Text>
          {history.error ? <><Alert variant="error">We couldn't load your bookings. Try again.</Alert><Button onPress={history.retry}>Retry your classes</Button></>
            : !classes ? <Text>Loading your classes…</Text> : !classes.length && <Text>You haven't joined a class. Enter the code from your coach.</Text>}
          {classes?.map((booking) => <View key={booking.id} style={{ gap: spacing.sm }}>
            <BookingDetails booking={booking} />
            <Button variant="secondary" accessibilityLabel={`View details for booking ${booking.id}`}
              onPress={() => onBooking(booking)}>View details</Button>
          </View>)}
          {history.page?.nextCursor && <Button loading={history.busy} onPress={() => { void history.more(); }}>More bookings</Button>}
        </>}
        <Text variant="heading">Available classes</Text>
        {list.error ? <><Alert variant="error">We couldn't load classes. Try again.</Alert><Button onPress={list.retry}>Retry classes</Button></>
          : !list.page ? <Text>Loading classes…</Text> : !list.page.items.length && <Text>No classes are available right now.</Text>}
        {list.page && <View accessibilityLiveRegion="polite"><Text>{list.page.items.length} classes found</Text></View>}
        {list.page?.items.map((session) => <Card key={session.id}>
          <View style={{ gap: spacing.sm }}>
            <SessionSummary session={session} />
            <Button variant="secondary" accessibilityLabel={`View class details for ${session.name}`}
              onPress={() => setSelection(session)}>View class details</Button>
          </View>
        </Card>)}
        {list.page?.nextCursor && <Button loading={list.busy} onPress={() => { void list.more(); }}>More classes</Button>}
      </>}
    </View>
  );
}
