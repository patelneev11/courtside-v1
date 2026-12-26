import { useCallback, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { Alert, Button, Card, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, spacing } from "@courtside/ui/tokens";
import type { Booking } from "../api/bookings";
import { BookingCheckout, SelectionSummary, playerBookingNotice } from "./BookingCheckout";
import { bookingKey, checkingBooking, useBookingAttempt } from "./booking-attempt";
import { BookingStatus } from "./BookingStatus";
import { CourtDiscovery } from "./CourtDiscovery";
import { courtChoice, money, type BookingChoice, type CourtSelection } from "./court-format";
import { ClassDiscovery } from "./ClassDiscovery";
import { CoachDiscovery } from "./CoachDiscovery";
import { MyBookings } from "./MyBookings";
import { RouteHeading } from "./RouteHeading";
import type { OwnerProfile } from "./profile-data";

const tabs = ["Courts", "Coaches", "Classes"] as const;
const tiers = { qualis: "Qualis", masters: "Masters", grand_slam: "Grand Slam" };
type Route = "discovery" | "detail" | "checkout" | "status" | "bookings";

function CourtDetail({ selection, onBack, onContinue }: { selection: CourtSelection; onBack: () => void; onContinue?: () => void }) {
  return (
    <View style={{ gap: spacing.md }}>
      <RouteHeading>Court details</RouteHeading>
      <SelectionSummary choice={courtChoice(selection)} />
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

export function BookScreen({ token, canBookCourts, isMinor = false, profile, onSeePlans }: {
  token: string; canBookCourts: boolean; isMinor?: boolean; profile?: OwnerProfile | null; onSeePlans: () => void;
}) {
  const theme = useTheme();
  const [route, setRoute] = useState<Route>("discovery");
  const [tab, setTab] = useState<(typeof tabs)[number]>("Courts");
  const [selection, setSelection] = useState<CourtSelection>();
  const [choice, setChoice] = useState<BookingChoice>();
  const [booking, setBooking] = useState<Booking>();
  const [refresh, setRefresh] = useState(0);
  const [showCoaches, setShowCoaches] = useState(false);
  const [showClasses, setShowClasses] = useState(false);
  const [coachId, setCoachId] = useState<string>();
  const keys = useRef(new Map<string, { key: string; bookingId?: string }>());
  const submitted = useRef<BookingChoice>(null);
  const tier = profile && "courtsideRating" in profile ? tiers[profile.subscriptionTier] : undefined;

  function choose(selection: CourtSelection) {
    setSelection(selection);
    setBooking(undefined);
    setRoute("detail");
  }

  function openCheckout(next: BookingChoice) {
    attempt.clearError();
    setChoice(next);
    setBooking(undefined);
    setRoute("checkout");
  }

  function getIdentity(item: BookingChoice["item"]) {
    const identity = JSON.stringify(item);
    const attempt = keys.current.get(identity) ?? { key: bookingKey() };
    keys.current.set(identity, attempt);
    return attempt;
  }

  const trackBooking = useCallback((result: Booking) => {
    for (const [identity, entry] of keys.current) {
      if (entry.bookingId !== result.id) continue;
      if (result.status === "cancelled" || (result.status === "failed" && result.retryable &&
        result.paymentState !== "processing" && result.paymentState !== "requires_action" && result.paymentState !== "succeeded")) {
        keys.current.delete(identity);
      }
    }
  }, []);

  function selectBooking(result: Booking) {
    trackBooking(result);
    setBooking(result);
    setRoute("status");
  }

  const attempt = useBookingAttempt(token, getIdentity, (result) => {
    if (submitted.current) {
      const entry = keys.current.get(JSON.stringify(submitted.current.item));
      if (entry) entry.bookingId = result.id;
    }
    trackBooking(result);
    setChoice(submitted.current ?? undefined);
    if (result.status === "pending" && result.paymentState === "requires_action" && result.paymentAction) {
      setBooking(result);
      setRoute("checkout");
    } else selectBooking(result);
  });
  const matchingCheckout = route === "checkout" && JSON.stringify(choice?.item) === JSON.stringify(attempt.pending);

  function observeBooking(result: Booking) {
    const request = attempt.pending;
    if (request) {
      const entry = keys.current.get(JSON.stringify(request));
      if (entry?.bookingId === result.id) attempt.reconcile(request, result);
    }
    trackBooking(result);
  }

  function switchTab(next: typeof tab) {
    if (next === "Coaches") setShowCoaches(true);
    if (next === "Classes") setShowClasses(true);
    setTab(next);
  }

  function reserve(next: BookingChoice) {
    if (!canBookCourts || (isMinor && next.item.kind === "lesson") || attempt.busy ||
      (attempt.pending && JSON.stringify(next.item) !== JSON.stringify(attempt.pending))) return;
    submitted.current = next;
    void attempt.submit(next.item);
  }

  function backToDiscovery() {
    setSelection(undefined);
    setChoice(undefined);
    setBooking(undefined);
    attempt.clearError();
    setRoute("discovery");
    setRefresh((value) => value + 1);
  }

  return (
    <View style={{ gap: spacing.md }}>
      {attempt.pending && !matchingCheckout && (
        <View style={{ gap: spacing.sm }}>
          <Alert variant="warning">{checkingBooking}</Alert>
          <Button variant="secondary" loading={attempt.busy}
            onPress={() => { if (submitted.current) reserve(submitted.current); }}>Check status</Button>
          {route !== "bookings" && <Button variant="ghost" onPress={() => setRoute("bookings")}>My bookings</Button>}
        </View>
      )}
      <View style={{ display: route === "discovery" ? "flex" : "none", gap: spacing.md }}>
        <RouteHeading>Book</RouteHeading>
        <View accessibilityRole="tablist" accessibilityLabel="Booking categories" style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
          {tabs.map((name) => (
            <Pressable key={name} accessibilityRole="tab" accessibilityState={{ selected: tab === name }} aria-selected={tab === name}
              onPress={() => switchTab(name)} style={{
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
          <CoachDiscovery token={token} canBook={canBookCourts} isMinor={isMinor} onSelect={openCheckout}
            coachId={coachId} onCoach={setCoachId} homeCity={profile?.homeCity} homeState={profile?.homeState}
            onBrowseClasses={() => switchTab("Classes")} />
        </View>}
        {showClasses && <View style={{ display: tab === "Classes" ? "flex" : "none" }}>
          <ClassDiscovery token={token} canBook={canBookCourts} onSelect={openCheckout}
            onCoach={(id) => { setCoachId(id); switchTab("Coaches"); }}
            onBooking={(current) => { setChoice(undefined); selectBooking(current); }} bookingRevision={refresh} />
        </View>}
      </View>
      {route === "detail" && selection && <CourtDetail selection={selection} onBack={() => setRoute("discovery")}
        onContinue={canBookCourts ? () => openCheckout(courtChoice(selection)) : undefined} />}
      {route === "checkout" && <BookingCheckout token={token} canBook={canBookCourts} tier={tier} choice={choice} booking={booking}
        isMinor={isMinor} attempt={attempt} onReserve={reserve} onChange={backToDiscovery} onStatus={selectBooking} onSeePlans={onSeePlans}
        onBookings={() => setRoute("bookings")}
        onBrowseClasses={() => { backToDiscovery(); switchTab("Classes"); }} />}
      {route === "status" && booking && <BookingStatus token={token} initial={booking} choice={choice} onDone={backToDiscovery} onUpdate={trackBooking}
        onBookings={() => setRoute("bookings")} onResume={(current) => { setBooking(current); setRoute("checkout"); }} />}
      {route === "bookings" && <MyBookings token={token} onBack={() => setRoute("discovery")} onUpdate={observeBooking}
        onResume={(current) => { setSelection(undefined); setChoice(undefined); setBooking(current); setRoute("checkout"); }} />}
    </View>
  );
}
