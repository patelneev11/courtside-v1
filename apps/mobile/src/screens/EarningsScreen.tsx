import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Platform, View } from "react-native";
import { Alert, Badge, Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { createConnectOnboarding, getConnectStatus, listPayouts, type ConnectStatus, type Payout } from "../api/coach";
import { useBookingPage } from "./booking-discovery";
import { bookingKey } from "./booking-attempt";
import { clockTime, errorCode, Failure, retryTime, Status, supportText, useCooldown, useForeground } from "./controls";
import { money } from "./court-format";
import { RouteHeading } from "./RouteHeading";

const privateMessage = "Payouts are available only to eligible adult coaches.";
const ineligible = (code?: string) => code === "AGE_INELIGIBLE" || code === "MINOR_COACH_PAYOUT_RESTRICTED";
const setupNames = { not_started: "Not started", pending: "In progress", complete: "Complete" };
const payoutNames: Record<Payout["status"], string> = {
  pending: "Pending", in_transit: "In transit", paid: "Paid", failed: "Failed", canceled: "Canceled",
};
const date = (value: string) => new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const createdTime = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function EarningsScreen({ token, isMinor, active = true }: { token: string; isMinor: boolean; active?: boolean }) {
  const [status, setStatus] = useState<ConnectStatus>();
  const [statusError, setStatusError] = useState<string>();
  const [restricted, setRestricted] = useState(false);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<{ url: string; expiresAt: string }>();
  const [failure, setFailure] = useState<{ message: string; retryAt?: number }>();
  const key = useRef<string>(undefined);
  const foreground = useForeground();
  const waiting = useCooldown(failure?.retryAt);
  const visible = active && foreground && !isMinor;

  const payouts = useBookingPage(useCallback((cursor?: string) => isMinor
    ? Promise.resolve({ items: [] as Payout[], nextCursor: null }) : listPayouts(token, cursor), [token, isMinor]), revision);

  // Status is re-read whenever the coach returns from Stripe or to this tab.
  useEffect(() => {
    if (!visible) return;
    let live = true;
    getConnectStatus(token).then((next) => {
      if (!live) return;
      setStatus(next);
      setStatusError(undefined);
    }, (cause) => {
      if (!live) return;
      if (ineligible(errorCode(cause))) setRestricted(true);
      setStatusError((errorCode(cause) === "BOOKING_PROVIDER_UNAVAILABLE" ? "Stripe setup is unavailable."
        : errorCode(cause) === "NETWORK_ERROR" ? "You're offline. Check your connection and try again."
          : "We couldn't check payout setup.") + supportText(cause));
    });
    return () => { live = false; };
  }, [token, visible, revision]);

  async function open(url: string) {
    try {
      await Linking.openURL(url);
      setLink(undefined);
    } catch {
      setFailure({ message: "We couldn't open Stripe. Try again." });
    }
  }

  async function setUp() {
    if (busy || waiting) return;
    setFailure(undefined);
    setBusy(true);
    try {
      key.current ??= bookingKey();
      let next = await createConnectOnboarding(token, key.current);
      if (Date.parse(next.expiresAt) <= Date.now()) {
        key.current = bookingKey();
        next = await createConnectOnboarding(token, key.current);
      }
      key.current = undefined;
      if (!next.url.startsWith("https://") || Date.parse(next.expiresAt) <= Date.now()) throw new Error("unusable link");
      // Browsers block a new tab that isn't opened directly from a press.
      if (Platform.OS === "web") setLink(next);
      else await open(next.url);
    } catch (cause) {
      const code = errorCode(cause);
      if (ineligible(code)) setRestricted(true);
      setFailure({
        message: (code === "RATE_LIMITED" ? "Too many requests. Try again later." : "Stripe setup is unavailable.") + supportText(cause),
        retryAt: retryTime(cause),
      });
    } finally {
      setBusy(false);
    }
  }

  function openLink() {
    if (!link) return;
    if (Date.parse(link.expiresAt) <= Date.now()) {
      setLink(undefined);
      setFailure({ message: "That setup link expired. Start setup again for a new one." });
      return;
    }
    void open(link.url);
  }

  if (isMinor || restricted) return <View style={{ gap: spacing.md }}>
    <RouteHeading>Earnings</RouteHeading>
    <Alert variant="info">{privateMessage}</Alert>
  </View>;

  const readiness = status && `Setup: ${setupNames[status.onboardingState]}. ` +
    `Card payments: ${status.chargesEnabled ? "Enabled" : "Not enabled"}. Payouts: ${status.payoutsEnabled ? "Enabled" : "Not enabled"}.`;
  return (
    <View style={{ gap: spacing.lg }}>
      <RouteHeading>Earnings</RouteHeading>
      <Card>
        <View style={{ gap: spacing.sm }}>
          <Badge>Sandbox</Badge>
          <Text variant="heading">Payout setup</Text>
          <Status message={!status && !statusError ? "Checking payout setup…" : readiness} />
          <Failure message={statusError}>
            <Button variant="secondary" onPress={() => { setStatusError(undefined); setRevision((value) => value + 1); }}>Retry payout setup</Button>
          </Failure>
          <Text variant="caption">Stripe collects your banking and identity details. Courtside never does. Finishing setup doesn't guarantee payments or payouts are enabled.</Text>
          <Failure message={failure?.message} />
          {waiting && failure?.retryAt && <Text>You can try again after {clockTime(failure.retryAt)}.</Text>}
          {link ? <Button onPress={openLink}>Open Stripe setup</Button>
            : status && !(status.onboardingState === "complete" && status.chargesEnabled && status.payoutsEnabled) && (
              <Button loading={busy} disabled={waiting} onPress={() => { void setUp(); }}>
                {busy ? "Opening setup" : status.onboardingState === "not_started" ? "Set up payouts" : "Continue setup"}
              </Button>
            )}
          {status && <Button variant="ghost" onPress={() => { setLink(undefined); setRevision((value) => value + 1); }}>Refresh status</Button>}
        </View>
      </Card>
      <Text variant="heading">Payouts</Text>
      <Status message={!payouts.page && !payouts.error ? "Loading payouts…" : undefined} />
      {payouts.error && <Failure message="We couldn't load payouts.">
        <Button variant="secondary" onPress={payouts.retry}>Retry payouts</Button>
      </Failure>}
      {payouts.page && !payouts.page.items.length && <Text>No payouts yet.</Text>}
      {payouts.page?.items.map((payout) => <Card key={payout.id}>
        <View style={{ gap: spacing.xs }}>
          <Text variant="subheading">{money(payout.amountCents, payout.currency)}</Text>
          <Text variant="label">Status: {payoutNames[payout.status] ?? "Unknown"}</Text>
          <Text>Created {createdTime(payout.createdAt)}</Text>
          <Text>{payout.estimatedArrivalAt ? `Estimated arrival ${date(payout.estimatedArrivalAt)}` : "No arrival estimate"}</Text>
        </View>
      </Card>)}
      {payouts.page?.nextCursor && <Button variant="secondary" loading={payouts.busy} onPress={() => { void payouts.more(); }}>More payouts</Button>}
    </View>
  );
}
