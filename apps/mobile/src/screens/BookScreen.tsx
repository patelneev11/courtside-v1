import { useState } from "react";
import { Linking, Pressable, View } from "react-native";
import { Alert, Button, Card, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, spacing } from "@courtside/ui/tokens";
import type { Booking } from "../api/bookings";
import { checkingBooking, useBookingAttempt } from "./booking-attempt";
import { BookingCheckout, CourtSummary, playerBookingNotice } from "./BookingCheckout";
import { BookingStatus } from "./BookingStatus";
import { ClassDiscovery } from "./ClassDiscovery";
import { CoachDiscovery } from "./CoachDiscovery";
import { CourtDiscovery } from "./CourtDiscovery";
import { money, type CourtSelection } from "./court-format";
import { MyBookings } from "./MyBookings";
import { RouteHeading } from "./RouteHeading";
import type { OwnerProfile } from "./profile-data";

const tabs = ["Courts", "Coaches", "Classes"] as const;
const tiers = { qualis: "Qualis", masters: "Masters", grand_slam: "Grand Slam" };
type Route = "discovery" | "detail" | "checkout" | "status" | "bookings";

function CourtDetail({ selection, onBack, onContinue }: { selection: CourtSelection; onBack: () => void; onContinue?: () => void }) {
  const [error, setError] = useState(false);
  function directions() {
    const place = `${selection.club.name}, ${selection.club.city}, ${selection.club.state}`;
    void Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`).catch(() => setError(true));
  }
  return (
    <View style={{ gap: spacing.md }}>
      <RouteHeading>Court details</RouteHeading>
      <CourtSummary selection={selection} />
      <Button variant="secondary" onPress={directions}>Get directions</Button>
      {error && <Alert variant="error">We couldn't open directions.</Alert>}
      <Text>Cancellation is subject to the club’s policy.</Text>
      <Button variant="ghost" onPress={onBack}>Back to courts</Button>
      <Card>
        <View style={{ gap: spacing.sm }}>
          <Text variant="subheading">{money(selection.slot.priceCents, selection.slot.currency)}</Text>
          {onContinue ? <Button size="lg" onPress={onContinue}>Continue to payment</Button> : <Alert variant="info">{playerBookingNotice}</Alert>}
        </View>
      </Card>
    </View>
  );
}

export function BookScreen({ token, canBookCourts, profile, onSeePlans }: {
  token: string; canBookCourts: boolean; profile?: OwnerProfile | null; onSeePlans: () => void;
}) {
  const theme = useTheme();
  const [route, setRoute] = useState<Route>("discovery");
  const [tab, setTab] = useState<(typeof tabs)[number]>("Courts");
  const [selection, setSelection] = useState<CourtSelection>();
  const [booking, setBooking] = useState<Booking>();
  const [refresh, setRefresh] = useState(0);
  const [showCoaches, setShowCoaches] = useState(false);
  const [showClasses, setShowClasses] = useState(false);
  const [coachId, setCoachId] = useState<string>();
  const tier = profile && "courtsideRating" in profile ? tiers[profile.subscriptionTier] : undefined;

  const attempt = useBookingAttempt(token, (result) => {
    setBooking(result);
    setRoute(result.status === "pending" && result.paymentState === "requires_action" && result.paymentAction ? "checkout" : "status");
  });
  const currentCourt = selection && attempt.pending?.kind === "court"
    && attempt.pending.clubId === selection.club.id && attempt.pending.slotRef === selection.slot.slotRef;

  function switchTab(next: typeof tab) {
    attempt.clearError();
    if (next !== "Courts") setSelection(undefined);
    if (next === "Coaches") setShowCoaches(true);
    if (next === "Classes") setShowClasses(true);
    setTab(next);
  }

  function choose(selection: CourtSelection) {
    attempt.clearError();
    setSelection(selection);
    setBooking(undefined);
    setRoute("detail");
  }

  function selectBooking(result: Booking) {
    setBooking(result);
    setRoute("status");
  }

  function backToCourts() {
    setSelection(undefined);
    setBooking(undefined);
    setRoute("discovery");
    attempt.clearError();
    setRefresh((value) => value + 1);
  }

  return (
    <View style={{ gap: spacing.md }}>
      {attempt.pending && !(route === "checkout" && currentCourt) && (
        <View style={{ gap: spacing.sm }}>
          <Alert variant="warning">{checkingBooking}</Alert>
          <Button variant="secondary" loading={attempt.busy} disabled={attempt.error?.code === "IDEMPOTENCY_CONFLICT"}
            onPress={() => {
              if (attempt.pending) {
                if (!currentCourt) setSelection(undefined);
                void attempt.submit(attempt.pending);
              }
            }}>Check status</Button>
        </View>
      )}
      <View style={{ display: route === "discovery" ? "flex" : "none", gap: spacing.md }}>
        <RouteHeading>Book</RouteHeading>
        <View accessibilityRole="tablist" accessibilityLabel="Booking categories" style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
          {tabs.map((name) => (
            <Pressable key={name} accessibilityRole="tab" accessibilityState={{ selected: tab === name }} aria-selected={tab === name}
              disabled={attempt.busy} onPress={() => switchTab(name)} style={{
                minHeight: minTouchTarget, minWidth: minTouchTarget, justifyContent: "center", paddingHorizontal: spacing.sm,
                borderBottomWidth: spacing.xs, borderBottomColor: tab === name ? theme.primary : "transparent",
              }}><Text variant="label">{name}</Text></Pressable>
          ))}
        </View>
        <Button variant="secondary" onPress={() => setRoute("bookings")}>My bookings</Button>
        <View style={{ display: tab === "Courts" ? "flex" : "none" }}>
          <CourtDiscovery token={token} profile={profile} refresh={refresh} onSelect={choose} />
        </View>
        {showCoaches && <View style={{ display: tab === "Coaches" ? "flex" : "none" }}>
          <CoachDiscovery token={token} canBook={canBookCourts} attempt={attempt} onSeePlans={onSeePlans} coachId={coachId}
            onCoach={setCoachId} homeCity={profile?.homeCity} homeState={profile?.homeState}
            onBrowseClasses={() => { setCoachId(undefined); switchTab("Classes"); }} />
        </View>}
        {showClasses && <View style={{ display: tab === "Classes" ? "flex" : "none" }}>
          <ClassDiscovery token={token} canBook={canBookCourts} attempt={attempt} onSeePlans={onSeePlans}
            onCoach={(id) => { setCoachId(id); switchTab("Coaches"); }} onBooking={selectBooking} bookingRevision={refresh} />
        </View>}
      </View>
      {route === "detail" && selection && <CourtDetail selection={selection} onBack={() => setRoute("discovery")}
        onContinue={canBookCourts ? () => setRoute("checkout") : undefined} />}
      {route === "checkout" && <BookingCheckout token={token} canBookCourts={canBookCourts} tier={tier} selection={selection} booking={booking} attempt={attempt}
        onChange={backToCourts} onStatus={selectBooking} onSeePlans={onSeePlans} />}
      {route === "status" && booking && <BookingStatus token={token} initial={booking} selection={selection} onDone={backToCourts}
        onBookings={() => setRoute("bookings")} onResume={(current) => { setBooking(current); setRoute("checkout"); }} />}
      {route === "bookings" && <MyBookings token={token} onBack={() => setRoute("discovery")}
        onResume={(current) => { setSelection(undefined); setBooking(current); setRoute("checkout"); }} />}
    </View>
  );
}
