"use client";

import { Badge, Button, Input, Text } from "@courtside/ui/web";
import { useEffect, useState, type FormEvent } from "react";
import { api, type League, type LeagueEnrollment } from "@/lib/api";
import { isAmbiguous, isWriteLocked, setWriteLock, useWriteLock } from "@/lib/bookingAttempts";
import { useAccount } from "./AppShell";
import { collect, day, Feedback, money, Panel, StepTitle, useResource } from "./Phase2";
import { competitionRefused, errorCode, PlayNotice, PlayTable, usePlayWrite } from "./PlayShared";
import { StripeCheckout } from "./StripeCheckout";

const unavailableLeague = "This league is unavailable.";
const notFound = (code: string) =>
  code === "LEAGUE_NOT_FOUND" || code === "DIVISION_NOT_FOUND" || code === "LEAGUE_ENROLLMENT_NOT_FOUND";
const emptyLocation = { city: "", state: "" };
const season = (league: League) => `${day(league.startsAt)} – ${day(league.endsAt)}`;
const retryablePayment = (entry?: LeagueEnrollment) =>
  entry?.status === "pending" && entry.paymentState === "requires_action" && entry.retryable;

export function PlayLeagues({ initialLeagueId, restricted }: { initialLeagueId?: string; restricted: boolean }) {
  const [location, setLocation] = useState(emptyLocation);
  const [filters, setFilters] = useState(emptyLocation);
  const [selected, setSelected] = useState<League>();
  const [restore, setRestore] = useState(initialLeagueId);
  const leagues = useResource(() => collect((cursor) => api.leagues({ ...filters, cursor })), JSON.stringify(filters));
  const detail = selected ?? (restore ? leagues.data?.find(({ id }) => id === restore) : undefined);

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = { city: location.city.trim(), state: location.state.trim() };
    if (next.city === filters.city && next.state === filters.state) leagues.retry();
    setFilters(next);
    setRestore(undefined);
  }

  if (detail) return <LeagueDetail key={detail.id} league={detail} restricted={restricted} onBack={() => {
    setSelected(undefined);
    setRestore(undefined);
  }} />;
  return <>
    <Text variant="heading">Leagues</Text>
    <Panel>
      <form className="cs-stack" onSubmit={search} aria-label="Filter leagues">
        <div className="cs-grid">
          <Input label="City" value={location.city} onChangeText={(city) => setLocation({ ...location, city })} />
          <Input label="State" value={location.state} onChangeText={(state) => setLocation({ ...location, state })} />
        </div>
        <div className="cs-cta"><Button type="submit">Search leagues</Button></div>
      </form>
    </Panel>
    <PlayNotice resource={leagues} loading="Loading leagues…" error="We couldn’t load leagues." />
    {restore && leagues.data && !detail && <Feedback error="We couldn’t load this league." />}
    {leagues.data?.length === 0 && <Panel>
      <Text>No leagues match these filters.</Text>
      <div className="cs-cta"><Button variant="secondary" onPress={() => {
        if (!filters.city && !filters.state) leagues.retry();
        setLocation(emptyLocation);
        setFilters(emptyLocation);
      }}>Clear filters</Button></div>
    </Panel>}
    <div className="cs-grid">{leagues.data?.map((league) => <Panel key={league.id}>
      <Text variant="subheading">{league.name}</Text>
      <Text>{league.city}, {league.state}</Text>
      <Text>{season(league)}</Text>
      <Text>Entry fee: {league.feeCents ? money(league.feeCents, league.currency) : "Free"}</Text>
      <div className="cs-cta"><Button variant="secondary" onPress={() => setSelected(league)}>View {league.name}</Button></div>
    </Panel>)}</div>
  </>;
}

function savedEnrollment(key: string) {
  try { return typeof window === "undefined" ? undefined : sessionStorage.getItem(key) ?? undefined; }
  catch { return undefined; }
}

function LeagueDetail({ league, restricted, onBack }: { league: League; restricted: boolean; onBack: () => void }) {
  const account = useAccount();
  const enrollmentKey = `courtside:league:${account?.id ?? ""}:${league.id}`;
  const attemptKey = `${enrollmentKey}:attempt`;
  const [storedId, setStoredId] = useState(() => savedEnrollment(enrollmentKey));
  const [created, setCreated] = useState<LeagueEnrollment>();
  const [selectedDivisionId, setSelectedDivisionId] = useState<string>();
  const [locked, setLocked] = useState(false);
  const [refused, setRefused] = useState(false);
  const [error, setError] = useState("");
  const write = usePlayWrite();
  const lookup = useResource(() => api.leagueEnrollment(league.id, storedId!), storedId ?? null);
  const divisions = useResource(() => collect((cursor) => api.leagueDivisions(league.id, { cursor })), league.id);
  const entry = lookup.data ?? created;
  const lookupCode = errorCode(lookup.error);
  const ineligible = restricted || refused || competitionRefused(lookupCode);
  const canJoin = entry ? entry.status === "failed" && entry.retryable : !storedId;
  const divisionId = selectedDivisionId ?? (entry?.status === "confirmed" ? entry.divisionId : null);

  async function join() {
    if (!canJoin || locked || ineligible || write.busy) return;
    setError("");
    let submitted = false;
    let replay = false;
    try {
      const next = await write.run("enroll", (makeKey) => api.createLeagueEnrollment(league.id, () => {
        const saved = sessionStorage.getItem(attemptKey);
        replay = !!saved;
        const key = saved ?? makeKey();
        sessionStorage.setItem(attemptKey, key);
        submitted = true;
        return key;
      }));
      if (!next) return;
      // A replayed response can be stale, so checkout waits for the owner read.
      setCreated(replay ? undefined : next);
      setStoredId(replay ? next.id : undefined);
      try {
        sessionStorage.setItem(enrollmentKey, next.id);
        sessionStorage.removeItem(attemptKey);
      } catch {}
    } catch (failure) {
      const code = errorCode(failure);
      if (submitted && !isAmbiguous(failure) && code !== "RATE_LIMITED") {
        try { sessionStorage.removeItem(attemptKey); } catch {}
      }
      if (code === "ENTITLEMENT_REQUIRED") setLocked(true);
      else if (competitionRefused(code)) setRefused(true);
      else setError(code === "LEAGUE_ENROLLMENT_UNAVAILABLE" ? "League entry is unavailable." :
        code === "LEAGUE_ENROLLMENT_CONFLICT" ? "You already have an entry in this league." :
        code === "BOOKING_PROVIDER_UNAVAILABLE" ? "Payment is unavailable. Try again to recover your entry." :
        notFound(code) ? unavailableLeague : "We couldn’t confirm your entry. Try again.");
    }
  }

  return <div className="cs-stack">
    <div className="cs-cta"><Button variant="secondary" disabled={write.busy} onPress={onBack}>Back to leagues</Button></div>
    <Panel>
      <StepTitle>{league.name}</StepTitle>
      <Text>{league.city}, {league.state}</Text>
      <Text>Season: {season(league)}</Text>
      <Text>Entry fee: {league.feeCents ? money(league.feeCents, league.currency) : "Free"}</Text>
      <Text>Your Courtside rating helps place you in a division.</Text>
      {ineligible && <Text>This account isn’t eligible to join this league.</Text>}
      {!ineligible && canJoin && !locked && <div className="cs-cta">
        <Button loading={write.busy} onPress={join}>{write.busy ? "Joining" : "Join league"}</Button>
      </div>}
      {locked && <Text>Your current plan doesn’t include entry to this league.</Text>}
      <Feedback error={error} />
    </Panel>
    {!competitionRefused(lookupCode) && <PlayNotice resource={lookup} loading="Checking entry status…"
      error={notFound(lookupCode) ? unavailableLeague : "We couldn’t check your entry status."} />}
    {entry && <EnrollmentStatus key={entry.id} entry={entry} checkedEntry={lookup.data} league={league} checking={lookup.loading}
      onCheck={() => { if (storedId === entry.id) lookup.retry(); else setStoredId(entry.id); }} />}
    <Panel>
      <Text variant="heading">Divisions</Text>
      <PlayNotice resource={divisions} loading="Loading divisions…"
        error={notFound(errorCode(divisions.error)) ? unavailableLeague : "We couldn’t load divisions."} />
      {divisions.data?.length === 0 && <Text>No divisions are listed yet.</Text>}
      {!!divisions.data?.length && <ul>{divisions.data.map((division) => <li key={division.id}>
        {division.name} {entry?.status === "confirmed" && entry.divisionId === division.id && <Badge>Your division</Badge>}
        {!ineligible && <div className="cs-cta"><Button variant="secondary" onPress={() => setSelectedDivisionId(division.id)}>
          View standings for {division.name}
        </Button></div>}
      </li>)}</ul>}
    </Panel>
    {!ineligible && divisionId && <Standings leagueId={league.id} divisionId={divisionId}
      confirmedEnrollmentId={entry?.status === "confirmed" && entry.divisionId === divisionId ? entry.id : undefined} />}
  </div>;
}

function EnrollmentStatus({ entry, checkedEntry, league, checking, onCheck }: {
  entry: LeagueEnrollment; checkedEntry?: LeagueEnrollment; league: League; checking: boolean; onCheck: () => void;
}) {
  const account = useAccount();
  const paymentKey = `courtside:league-payment:${account?.id ?? ""}:${entry.id}`;
  const submitted = useWriteLock(paymentKey);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (retryablePayment(checkedEntry) && isWriteLocked(paymentKey)) {
      try { setWriteLock(paymentKey, false); } catch {}
    }
  }, [checkedEntry, paymentKey]);
  if (entry.status === "confirmed") return <Panel>
    <Text variant="heading">Entry confirmed</Text>
    <Feedback status={`You’re in ${league.name}.`} />
  </Panel>;
  if (entry.status !== "pending") return <Panel><Text>Entry {entry.status}.</Text></Panel>;
  const payment = !account?.isMinor && entry.paymentState === "requires_action" && (!submitted || paying) ? entry.paymentAction : null;
  const paymentError = payment && !submitted && retryablePayment(checkedEntry) ?
    checkedEntry?.failureReason === "card_expired" ? "Your card expired. Try another card." :
    checkedEntry?.failureReason === "payment_declined" ? "Your card was declined. Try another card." :
    "We couldn’t complete payment. Review your entry and try again." : undefined;
  const total = money(entry.pricing.totalCents, entry.pricing.currency);
  return <Panel>
    <Text variant="heading">{payment ? "Review and pay" : "Confirming your entry"}</Text>
    {payment && <>
      <dl className="cs-stack">
        <div className="cs-row cs-between"><dt>Entry fee</dt><dd>{money(entry.pricing.subtotalCents, entry.pricing.currency)}</dd></div>
        <div className="cs-row cs-between"><dt>Fees</dt><dd>{money(entry.pricing.feeCents, entry.pricing.currency)}</dd></div>
        <div className="cs-row cs-between"><dt>Total</dt><dd>{total}</dd></div>
      </dl>
      <StripeCheckout key={payment.clientSecret} clientSecret={payment.clientSecret} returnTo={`/play?league=${encodeURIComponent(league.id)}`}
        total={total} disabled={checking} onStart={() => {
          try {
            if (isWriteLocked(paymentKey)) return false;
            setWriteLock(paymentKey, true);
            setPaying(true);
            return true;
          } catch {
            setError("Secure session storage is unavailable. No payment was submitted.");
            return false;
          }
        }} onValidationError={() => { setWriteLock(paymentKey, false); setPaying(false); }}
        onSettled={() => { setPaying(false); }} />
    </>}
    <Feedback error={error || paymentError} />
    <div className="cs-cta"><Button variant="secondary" loading={checking} disabled={paying} onPress={onCheck}>Check status</Button></div>
  </Panel>;
}

function Standings({ leagueId, divisionId, confirmedEnrollmentId }: {
  leagueId: string; divisionId: string; confirmedEnrollmentId?: string;
}) {
  const standings = useResource(() => collect((cursor) => api.divisionStandings(leagueId, divisionId, { cursor })),
    JSON.stringify([leagueId, divisionId, confirmedEnrollmentId]));
  const code = errorCode(standings.error);
  const restricted = code === "FORBIDDEN" || competitionRefused(code);
  return <Panel>
    <Text variant="heading">Standings</Text>
    {restricted ? <Feedback error="Standings are only available to eligible division members." /> :
      <PlayNotice resource={standings} loading="Loading standings…"
        error={notFound(code) ? unavailableLeague : "We couldn’t load standings."} />}
    {standings.data?.length === 0 && <Text>No results yet.</Text>}
    {!!standings.data?.length && <PlayTable label="Division standings" headers={["Rank", "Player", "Wins", "Losses"]}
      rows={standings.data.map(({ rank, displayName, wins, losses }, index) => ({ key: String(index), cells: [rank, displayName, wins, losses] }))} />}
  </Panel>;
}
