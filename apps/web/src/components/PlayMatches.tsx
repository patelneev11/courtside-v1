"use client";

import { Badge, Button, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { api, type MatchSetScore, type SinglesMatch } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { useAccount } from "./AppShell";
import { collect, day, Feedback, Panel, SelectField, StepTitle, time, useResource } from "./Phase2";
import { SafetyActions, type SafetyHandoff } from "./PlaySafety";
import { competitionRefused, errorCode, PlayNotice, usePlayWrite } from "./PlayShared";

const matchStatuses: Record<SinglesMatch["status"], string> = {
  unscheduled: "Time not set", scheduled: "Scheduled", awaiting_confirmation: "Awaiting score report",
  disputed: "Disputed", confirmed: "Confirmed", forfeited: "Forfeited",
};
export const matchStatus = (match: SinglesMatch) => match.result?.resolution === "authorized_review" ?
  "Verified after review" : matchStatuses[match.status];
export const matchEvent = (match: SinglesMatch) => match.source === "league" ? "League match" : "Gauntlet match";
export const opponentName = (match: SinglesMatch, viewerId: string) =>
  match.playerA.userId === viewerId ? match.playerB.displayName : match.playerA.displayName;
export const matchDateTime = (iso: string) => `${day(iso)} · ${time(iso)}`;
const hasReported = (match: SinglesMatch, viewerId: string) =>
  match.scoreReports.some((report) => report.reportedByUserId === viewerId);
export const matchAction = (match: SinglesMatch, viewerId: string) =>
  match.status === "awaiting_confirmation" && !hasReported(match, viewerId) ? "Enter score" :
  match.status === "unscheduled" && !match.scheduleProposal ? "Propose a time" : "View match";
const scoreText = (sets: MatchSetScore[]) => sets.map(({ playerAGames, playerBGames }, index) =>
  `Set ${index + 1}: ${playerAGames}–${playerBGames}`).join(", ");
const matchUnavailable = (code: string) => code === "MATCH_NOT_FOUND" || code === "FORBIDDEN" || competitionRefused(code);

type DetailProps = { onUpdated: () => void; onHidden: (handoff: SafetyHandoff) => void };

export function PlayMatchDetail({ id, onBack, onUpdated, onHidden }: DetailProps & { id: string; onBack: () => void }) {
  const account = useAccount();
  const resource = useResource(() => api.match(id), account && !account.isMinor ? id : null);
  const code = errorCode(resource.error);
  const notFound = code === "MATCH_NOT_FOUND" || (resource.error instanceof AuthError && resource.error.status === 404);
  useEffect(() => {
    if (notFound) onHidden({ target: { kind: "match", id }, blocked: false });
  }, [id, notFound, onHidden]);
  if (notFound) return null;
  return <div className="cs-stack">
    <StepTitle>Match details</StepTitle>
    <div className="cs-cta"><Button variant="secondary" onPress={onBack}>Back to Play</Button></div>
    {account?.isMinor ? <Text>This match is unavailable.</Text> : <PlayNotice resource={resource} loading="Loading match…"
      error={matchUnavailable(code) ? "This match is unavailable." : "We couldn’t load this match."} />}
    {resource.data && account && <MatchDetails initial={resource.data} viewerId={account.id} onUpdated={onUpdated} onHidden={onHidden} />}
  </div>;
}

function MatchDetails({ initial, viewerId, onUpdated, onHidden }: DetailProps & { initial: SinglesMatch; viewerId: string }) {
  const [match, setMatch] = useState(initial);
  const [now, setNow] = useState(() => Date.now());
  const [formOpen, setFormOpen] = useState(false);
  const [pending, setPending] = useState("");
  const [feedback, setFeedback] = useState<{ error?: string; status?: string }>({});
  const [unavailable, setUnavailable] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [bookingId, setBookingId] = useState("");
  const write = usePlayWrite();
  const proposal = match.scheduleProposal;
  const otherProposal = proposal && proposal.proposedByUserId !== viewerId;
  const canSchedule = ["unscheduled", "scheduled"].includes(match.status);
  const ownReport = match.scoreReports.find((report) => report.reportedByUserId === viewerId);
  const endedAt = match.scheduledEndsAt ? Date.parse(match.scheduledEndsAt) : undefined;
  const canReport = !ownReport && (match.status === "awaiting_confirmation" ||
    (match.status === "scheduled" && endedAt !== undefined && endedAt <= now));
  const forfeitWinner = match.result?.resolution === "forfeit" ?
    [match.playerA, match.playerB].find(({ userId }) => userId === match.result?.winnerUserId) : undefined;
  const disabled = write.busy || needsRefresh;
  const showForm = canSchedule && (!proposal || formOpen);
  const bookings = useResource(async () => (await collect((cursor) => api.bookings({ cursor }))).filter((booking) =>
    booking.item.kind === "court" && booking.status === "confirmed" && Date.parse(booking.endsAt) > Date.now()),
  showForm ? "match-bookings" : null);
  const clubs = useResource(async () => new Map((await collect((cursor) => api.clubs({ cursor })))
    .map(({ id, name }) => [id, name])), bookings.data?.length ? "match-booking-clubs" : null);
  useEffect(() => {
    if (match.status !== "scheduled" || endedAt === undefined || endedAt <= now) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(Math.max(0, endedAt - Date.now()), 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [endedAt, match.status, now]);

  function hide(code: string) {
    setUnavailable(true);
    onUpdated();
    if (code === "MATCH_NOT_FOUND") onHidden({ target: { kind: "match", id: match.id }, blocked: false });
  }

  async function refresh() {
    try {
      setMatch(await api.match(match.id));
      setNow(Date.now());
      setNeedsRefresh(false);
      onUpdated();
    } catch (failure) {
      const code = errorCode(failure);
      if (matchUnavailable(code)) hide(code);
      else setFeedback({ error: "We couldn’t refresh this match. Try again." });
    }
  }

  async function save(target: string, loading: string, request: (key: () => string) => Promise<SinglesMatch>,
    error: string, status?: string) {
    if (needsRefresh) return;
    setFeedback({});
    setPending(loading);
    try {
      const next = await write.run(target, request);
      if (!next) return;
      setMatch(next);
      setNow(Date.now());
      setFormOpen(false);
      setFeedback({ status });
      onUpdated();
    } catch (failure) {
      const code = errorCode(failure);
      if (code === "MATCH_STATE_CONFLICT") {
        setFeedback({ error: "This match changed. Review the latest details before trying again." });
        setNeedsRefresh(true);
        await refresh();
      } else if (matchUnavailable(code)) hide(code);
      else setFeedback({ error });
    }
  }

  function propose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const start = new Date(String(form.get("startsAt")));
    const end = new Date(String(form.get("endsAt")));
    if (!Number.isFinite(+start) || !Number.isFinite(+end) || end <= start) {
      setFeedback({ error: "Choose a match end time after the start time." });
      return;
    }
    const booking = bookings.data?.find((item) => item.id === bookingId);
    if (booking && (Date.parse(booking.startsAt) > +start || Date.parse(booking.endsAt) < +end)) {
      setFeedback({ error: "Choose a court booking that covers this time." });
      return;
    }
    const input = { startsAt: start.toISOString(), endsAt: end.toISOString(), ...(booking && { bookingId: booking.id }) };
    void save(`proposal:${JSON.stringify(input)}`, "Sending proposal", (key) => api.proposeMatchSchedule(match.id, input, key),
      "We couldn’t save this time. Try again.", "Proposal sent. Waiting for your opponent.");
  }

  function report(sets: MatchSetScore[]) {
    void save(`score:${JSON.stringify(sets)}`, "Submitting score", (key) => api.reportMatchScore(match.id, { sets }, key),
      "We couldn’t save this result. Try again.");
  }

  if (unavailable) return <Feedback error="This match is unavailable." />;
  return <>
    <div tabIndex={-1}><Panel>
      <Text variant="heading">Schedule match</Text>
      <Text>{matchEvent(match)} · {opponentName(match, viewerId)}</Text>
      <div><Badge>{matchStatus(match)}</Badge></div>
      {match.scheduledStartsAt && <Text>Agreed time: {matchDateTime(match.scheduledStartsAt)}
        {match.scheduledEndsAt && ` – ${matchDateTime(match.scheduledEndsAt)}`}</Text>}
      {canSchedule && <>
        {proposal ? <>
          <Text>Proposed time: {matchDateTime(proposal.startsAt)} – {matchDateTime(proposal.endsAt)}</Text>
          <Text>{otherProposal ? "Your opponent proposed this time. It’s your turn to respond." : "Waiting for your opponent to respond."}</Text>
          <div className="cs-row cs-cta">
            {otherProposal && <Button disabled={disabled} onPress={() => void save(`accept:${proposal.id}`, "Accepting time",
              (key) => api.acceptMatchSchedule(match.id, { proposalId: proposal.id }, key),
              "We couldn’t save this time. Try again.", "Match scheduled.")}>Accept time</Button>}
            {!formOpen && <Button variant="secondary" disabled={disabled} onPress={() => setFormOpen(true)}>Propose another time</Button>}
          </div>
        </> : <Text>No time proposed yet.</Text>}
        {showForm && <form onSubmit={propose} className="cs-stack" aria-label="Propose a time">
          <Text>Times use your device time zone: {Intl.DateTimeFormat().resolvedOptions().timeZone}.</Text>
          <fieldset disabled={disabled} className="cs-fieldset cs-grid">
            <label className="cs-field">Start date and time<input name="startsAt" type="datetime-local" required autoFocus={!!proposal} /></label>
            <label className="cs-field">End date and time<input name="endsAt" type="datetime-local" required /></label>
            {!!bookings.data?.length && <SelectField label="Court booking (optional)" value={bookingId} onChange={setBookingId}
              options={[["", "No court booking"], ...bookings.data.map((booking) => {
                const club = booking.item.kind === "court" ? clubs.data?.get(booking.item.clubId) : undefined;
                const window = `${matchDateTime(booking.startsAt)} – ${time(booking.endsAt)}`;
                return [booking.id, [club, window, `Booking ${booking.id}`].filter(Boolean).join(" · ")] as const;
              })]} />}
          </fieldset>
          <PlayNotice resource={bookings} loading="Loading court bookings…" error="We couldn’t load your court bookings." />
          <Text>Sending a proposal doesn’t book a court.</Text>
          <div className="cs-row cs-cta"><Button type="submit" disabled={disabled}>Send proposal</Button>
            <Link href="/book" className="cs-link cs-action">Book a court</Link></div>
        </form>}
      </>}
    </Panel></div>
    <div tabIndex={-1}><Panel>
      <Text variant="heading">Match result</Text>
      <div role="status">
        {match.status === "awaiting_confirmation" && <Text>Waiting for the other score report.</Text>}
        {match.status === "disputed" && <Text>The score reports differ. This result does not count while in review.</Text>}
        {match.status === "forfeited" && <Text>Match forfeited.</Text>}
        {match.status === "confirmed" && match.result?.resolution === "authorized_review" && <Text>Verified after review</Text>}
        {match.status === "confirmed" && match.result?.resolution === "dual_confirmation" && <Text>Both score reports match</Text>}
        {forfeitWinner && <div><Text>Winner: {forfeitWinner.displayName}</Text></div>}
      </div>
      {ownReport && match.status === "awaiting_confirmation" && <Text>Your submitted score: {scoreText(ownReport.sets)}</Text>}
      {match.status === "confirmed" && !!match.result?.sets.length && <Text>Verified score: {scoreText(match.result.sets)}</Text>}
      {(match.status === "unscheduled" || match.status === "scheduled") && !ownReport && <Text>No score submitted.</Text>}
      {canReport && <ScoreEditor match={match} disabled={disabled} onReport={report} />}
    </Panel></div>
    <Feedback loading={write.busy ? pending : undefined} {...feedback} />
    {needsRefresh && <div className="cs-cta"><Button variant="secondary" onPress={() => void refresh()}>Refresh match</Button></div>}
    <SafetyActions target={{ kind: "match", id: match.id }} onBlocked={onHidden} />
  </>;
}

function ScoreEditor({ match, disabled, onReport }: {
  match: SinglesMatch; disabled: boolean; onReport: (sets: MatchSetScore[]) => void;
}) {
  const [values, setValues] = useState([["", ""]]);
  const complete = values.every((set) => set.every((value) => value !== ""));
  const sets = values.map(([a, b]) => ({ playerAGames: Number(a), playerBGames: Number(b) }));
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !complete) return;
    onReport(sets);
  }
  return <form className="cs-stack" aria-label="Enter match score" onSubmit={submit}>
    {values.map((set, index) => <fieldset key={index} className="cs-fieldset cs-grid" disabled={disabled}>
      <legend>Set {index + 1}</legend>
      {[match.playerA, match.playerB].map((player, side) => <label className="cs-field" key={side}>
        {player.displayName} · Set {index + 1}
        <input type="number" inputMode="numeric" min={0} step={1} required value={set[side]}
          onChange={(event) => setValues(values.map((pair, setIndex) => setIndex === index ?
            pair.map((value, playerIndex) => playerIndex === side ? event.target.value : value) : pair))} />
      </label>)}
    </fieldset>)}
    {complete && <Text>Score summary: {scoreText(sets)}</Text>}
    <div className="cs-row cs-cta">
      {values.length < 5 && <Button variant="secondary" disabled={disabled} onPress={() => setValues([...values, ["", ""]])}>Add set</Button>}
      {values.length > 1 && <Button variant="ghost" disabled={disabled} onPress={() => setValues(values.slice(0, -1))}>Remove last set</Button>}
      <Button type="submit" disabled={disabled || !complete}>Submit score</Button>
    </div>
  </form>;
}
