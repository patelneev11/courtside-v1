import { useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import { Button, Card, Text } from "@courtside/ui/native";
import { ApiError } from "../api/client";
import { getEnrollment, joinLeague, type LeagueEnrollment as Enrollment, type LeagueDivision } from "../api/play";
import { bookingKey } from "./booking-attempt";
import { money } from "./court-format";
import { ageRestricted, code } from "./play-data";
import { PlayColumn, PlayError, PlayStatus } from "./PlayControls";
import { SandboxPayment } from "./SandboxPayment";

type Attempt = { key: string; id?: string; startedAt: number };
const replayWindow = 24 * 60 * 60 * 1000;
const unavailable = "League entry is unavailable.";
const paymentReasons: Record<NonNullable<Enrollment["failureReason"]>, string> = {
  payment_declined: "Your card was declined.",
  card_expired: "Your card has expired.",
  payment_requires_action_timeout: "Payment authorization timed out.",
  provider_rejected: "The provider couldn't complete your entry.",
  hold_expired: "Your place was no longer held.",
  internal_error: "We couldn't complete your entry.",
};

async function readAttempt(storageKey: string): Promise<Attempt | null> {
  const result = Platform.OS === "web" ? globalThis.localStorage.getItem(storageKey) : await SecureStore.getItemAsync(storageKey);
  return result ? JSON.parse(result) as Attempt : null;
}

async function saveAttempt(storageKey: string, attempt: Attempt | null) {
  if (Platform.OS === "web") {
    if (attempt) globalThis.localStorage.setItem(storageKey, JSON.stringify(attempt));
    else globalThis.localStorage.removeItem(storageKey);
  } else if (attempt) await SecureStore.setItemAsync(storageKey, JSON.stringify(attempt));
  else await SecureStore.deleteItemAsync(storageKey);
}

export function LeagueEnrollment({ token, userId, leagueId, divisions, onRestricted }: {
  token: string; userId: string; leagueId: string; divisions: LeagueDivision[]; onRestricted: () => void;
}) {
  const storageKey = `courtside.enrollment.${userId}.${leagueId}`;
  const current = useRef<Attempt | null>(null);
  const active = useRef(false);
  const [enrollment, setEnrollment] = useState<Enrollment>();
  const [phase, setPhase] = useState<"loading" | "joining" | "checking">("loading");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [stopped, setStopped] = useState(false);

  useEffect(() => {
    let mounted = true;
    readAttempt(storageKey).then(async (attempt) => {
      if (!mounted) return;
      current.current = attempt;
      if (attempt?.id) {
        const result = await getEnrollment(token, leagueId, attempt.id);
        if (mounted) setEnrollment(result);
      } else if (attempt) setChecking(true);
    }).catch((cause: unknown) => {
      if (!mounted) return;
      if (ageRestricted(cause)) onRestricted();
      else if (code(cause) === "LEAGUE_ENROLLMENT_NOT_FOUND") {
        setError(unavailable);
        setStopped(true);
      } else if (current.current?.id) {
        setError("We couldn't check your entry. Check status before paying again.");
        setChecking(true);
      } else {
        setError("We couldn't restore your entry on this device.");
        setStopped(true);
      }
    }).finally(() => { if (mounted) setBusy(false); });
    return () => { mounted = false; };
  }, [storageKey, token, leagueId, onRestricted]);

  async function submit(mode: "join" | "check" | "new") {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError(undefined);
    setPhase(mode === "check" ? "checking" : "joining");
    if (mode === "check") setChecking(true);
    try {
      const replay = mode !== "new" && !!current.current;
      if (mode === "new" || !current.current) {
        const attempt = { key: bookingKey(), startedAt: Date.now() };
        await saveAttempt(storageKey, attempt);
        current.current = attempt;
      }
      const attempt = current.current;
      if (!attempt.id && Date.now() - attempt.startedAt >= replayWindow) {
        setError("We couldn't confirm your previous entry. Contact Courtside support before trying again.");
        setStopped(true);
        return;
      }
      if (attempt.id) {
        setEnrollment(await getEnrollment(token, leagueId, attempt.id));
      } else {
        const { enrollment: result, enrollmentId } = await joinLeague(token, leagueId, attempt.key);
        current.current = { ...attempt, id: enrollmentId };
        await saveAttempt(storageKey, current.current);
        setEnrollment(replay || result.status === "pending" ? await getEnrollment(token, leagueId, enrollmentId) : result);
      }
      setChecking(false);
    } catch (cause) {
      if (ageRestricted(cause)) onRestricted();
      else switch (code(cause)) {
        case "LEAGUE_NOT_FOUND":
        case "LEAGUE_ENROLLMENT_NOT_FOUND":
          setError(unavailable);
          setStopped(true);
          break;
        case "LEAGUE_ENROLLMENT_CONFLICT":
          setError("You already have an entry for this league. Contact Courtside support if you can't recover it.");
          setStopped(true);
          break;
        case "BOOKING_PROVIDER_UNAVAILABLE":
          setError("Payment is unavailable. Check your entry before paying again.");
          setChecking(true);
          break;
        case "LEAGUE_ENROLLMENT_UNAVAILABLE":
        case "VALIDATION_ERROR":
          if (current.current?.id) {
            setChecking(true);
          } else {
            await saveAttempt(storageKey, null).catch(() => undefined);
            current.current = null;
            setChecking(false);
          }
          setError(code(cause) === "LEAGUE_ENROLLMENT_UNAVAILABLE" ? unavailable : "We couldn't start your entry. Try again.");
          break;
        default:
          setError("We couldn't check your entry. Check status before paying again.");
          setChecking(!!current.current || !(cause instanceof ApiError));
      }
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  const confirmed = enrollment?.status === "confirmed";
  const pending = enrollment?.status === "pending";
  const canPay = pending && !checking && !stopped && enrollment.paymentState === "requires_action" &&
    (!enrollment.failureReason || enrollment.retryable) && enrollment.paymentAction;
  const canRestart = enrollment && (enrollment.status === "failed" || enrollment.status === "cancelled") &&
    enrollment.retryable && !enrollment.paymentAction &&
    !["requires_action", "processing", "succeeded"].includes(enrollment.paymentState);
  const total = enrollment ? money(enrollment.pricing.totalCents, enrollment.pricing.currency) : "";
  const status = confirmed ? "League entry confirmed." : pending
    ? ["processing", "succeeded"].includes(enrollment.paymentState) ? "Confirming your entry" : "Entry pending"
    : enrollment?.status === "failed" ? "League entry failed." : enrollment?.status === "cancelled" ? "League entry canceled." : undefined;
  const division = divisions.find(({ id }) => id === enrollment?.divisionId);
  return <Card><PlayColumn>
    <Text variant="subheading">League entry</Text>
    <PlayStatus>{busy ? { loading: "Loading league entry…", joining: "Joining", checking: "Checking status…" }[phase] : status}</PlayStatus>
    {enrollment && !stopped && <>
      <Text>Total: {total}</Text>
      {confirmed && <Text>{division ? `Assigned division: ${division.name}` : enrollment.divisionId ? "Your division is assigned." : "Division assignment pending."} Find your fixtures in Matches.</Text>}
      {enrollment.failureReason && <PlayError>{paymentReasons[enrollment.failureReason]}</PlayError>}
      {enrollment.paymentState === "refunded" && <Text>Payment refunded.</Text>}
    </>}
    {error && <PlayError focus>{error}</PlayError>}
    {!busy && canPay && <SandboxPayment key={enrollment.id} clientSecret={canPay.clientSecret} total={total}
      onComplete={() => submit("check")} onInterrupted={() => submit("check")} />}
    {!stopped && !confirmed && (checking || pending) && <Button variant="secondary" loading={busy}
      onPress={() => { void submit("check"); }}>Check status</Button>}
    {!stopped && !checking && !enrollment && (!busy || phase === "joining") && <Button loading={busy} onPress={() => { void submit("join"); }}>Join league</Button>}
    {!stopped && !checking && canRestart && <Button loading={busy} onPress={() => { void submit("new"); }}>Try a new entry</Button>}
  </PlayColumn></Card>;
}
