"use client";

import { Badge, Button, Modal, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { api, type MatchSetScore, type SinglesMatch } from "@/lib/api";
import { useAccount } from "./AppShell";
import { day, Feedback, Panel, StepTitle, time, useResource } from "./Phase2";
import { competitionRefused, errorCode, PlayNotice, usePlayWrite } from "./PlayShared";

const matchStatuses: Record<SinglesMatch["status"], string> = {
  unscheduled: "Time not set", scheduled: "Scheduled", awaiting_confirmation: "Waiting for confirmation",
  disputed: "Disputed", confirmed: "Confirmed", forfeited: "Forfeited",
};
export const matchStatus = (match: SinglesMatch) => match.result?.resolution === "authorized_review" ?
  "Verified after review" : matchStatuses[match.status];
export const matchEvent = (match: SinglesMatch) => match.source === "league" ? "League match" : "Gauntlet match";
export const opponentName = (match: SinglesMatch, viewerId: string) =>
  match.playerA.userId === viewerId ? match.playerB.displayName : match.playerA.displayName;
export const matchDateTime = (iso: string) => `${day(iso)} · ${time(iso)}`;
export const matchAction = (match: SinglesMatch) => match.status === "awaiting_confirmation" ? "Review score" :
  match.status === "unscheduled" && !match.scheduleProposal ? "Propose a time" : "View match";
const scoreText = (sets: MatchSetScore[]) => sets.map(({ playerAGames, playerBGames }, index) =>
  `Set ${index + 1}: ${playerAGames}–${playerBGames}`).join(", ");
const matchUnavailable = (code: string) => code === "MATCH_NOT_FOUND" || code === "FORBIDDEN" || competitionRefused(code);

export function PlayMatchDetail({ id, onBack, onUpdated }: { id: string; onBack: () => void; onUpdated: () => void }) {
  const account = useAccount();
  const resource = useResource(() => api.match(id), account && !account.isMinor ? id : null);
  const code = errorCode(resource.error);
  return <div className="cs-stack">
    <StepTitle>Match details</StepTitle>
    <div className="cs-cta"><Button variant="secondary" onPress={onBack}>Back to Play</Button></div>
    {account?.isMinor ? <Text>This match isn’t available.</Text> : <PlayNotice resource={resource} loading="Loading match…"
      error={matchUnavailable(code) ? "This match isn’t available." : "We couldn’t load this match."} />}
    {resource.data && account && <MatchDetails initial={resource.data} viewerId={account.id} onUpdated={onUpdated} />}
  </div>;
}

function MatchDetails({ initial, viewerId, onUpdated }: { initial: SinglesMatch; viewerId: string; onUpdated: () => void }) {
  const [match, setMatch] = useState(initial);
  const [now, setNow] = useState(() => Date.now());
  const [formOpen, setFormOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [disputing, setDisputing] = useState(false);
  const [feedback, setFeedback] = useState<{ error?: string; status?: string }>({});
  const [unavailable, setUnavailable] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const write = usePlayWrite();
  const proposal = match.scheduleProposal;
  const otherProposal = proposal && proposal.proposedByUserId !== viewerId;
  const canSchedule = ["unscheduled", "scheduled"].includes(match.status);
  const otherReport = match.scoreReports.find((report) => report.reportedByUserId !== viewerId);
  const ownReport = match.scoreReports.find((report) => report.reportedByUserId === viewerId);
  const canRespond = match.status === "awaiting_confirmation" && !!otherReport && !ownReport;
  const endedAt = match.scheduledEndsAt ? Date.parse(match.scheduledEndsAt) : undefined;
  const canReport = match.status === "scheduled" && !ownReport && endedAt !== undefined && endedAt <= now;
  const forfeitWinner = match.result?.resolution === "forfeit" ?
    [match.playerA, match.playerB].find(({ userId }) => userId === match.result?.winnerUserId) : undefined;
  const disabled = write.busy || needsRefresh;
  useEffect(() => {
    if (match.status !== "scheduled" || endedAt === undefined || endedAt <= now) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(Math.max(0, endedAt - Date.now()), 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [endedAt, match.status, now]);

  async function refresh() {
    try {
      setMatch(await api.match(match.id));
      setNow(Date.now());
      setNeedsRefresh(false);
      onUpdated();
    } catch (failure) {
      if (matchUnavailable(errorCode(failure))) setUnavailable(true);
      else setFeedback({ error: "We couldn’t refresh this match. Try again." });
    }
  }

  async function save(target: string, request: (key: () => string) => Promise<SinglesMatch>, error: string, status?: string) {
    if (needsRefresh) return;
    setFeedback({});
    try {
      const next = await write.run(target, request);
      if (!next) return;
      setMatch(next);
      setNow(Date.now());
      setFormOpen(false);
      setConfirming(false);
      setDisputing(false);
      setFeedback({ status });
      onUpdated();
    } catch (failure) {
      const code = errorCode(failure);
      if (code === "MATCH_STATE_CONFLICT") {
        setConfirming(false);
        setFeedback({ error: "This match changed. Review the latest details before trying again." });
        setNeedsRefresh(true);
        await refresh();
      } else if (matchUnavailable(code)) {
        setUnavailable(true);
        onUpdated();
      } else setFeedback({ error });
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
    const input = { startsAt: start.toISOString(), endsAt: end.toISOString() };
    void save(`proposal:${JSON.stringify(input)}`, (key) => api.proposeMatchSchedule(match.id, input, key),
      "We couldn’t save this time. Try again.", "Proposal sent. Waiting for your opponent.");
  }

  function report(sets: MatchSetScore[]) {
    void save(`score:${JSON.stringify(sets)}`, (key) => api.reportMatchScore(match.id, { sets }, key),
      "We couldn’t save this result. Try again.");
  }

  if (unavailable) return <Feedback error="This match isn’t available." />;
  return <>
    <Panel>
      <Text variant="heading">Schedule match</Text>
      <Text>{matchEvent(match)} · {opponentName(match, viewerId)}</Text>
      <div><Badge>{matchStatus(match)}</Badge></div>
      {match.scheduledStartsAt && <Text>Agreed time: {matchDateTime(match.scheduledStartsAt)}</Text>}
      {canSchedule && <>
        {proposal ? <>
          <Text>Proposed time: {matchDateTime(proposal.startsAt)} – {matchDateTime(proposal.endsAt)}</Text>
          <Text>{otherProposal ? "Your opponent proposed this time. It’s your turn to respond." : "Waiting for your opponent to respond."}</Text>
          {otherProposal && <div className="cs-row cs-cta">
            <Button disabled={disabled} onPress={() => void save(`accept:${proposal.id}`,
              (key) => api.acceptMatchSchedule(match.id, { proposalId: proposal.id }, key),
              "We couldn’t save this time. Try again.", "Match scheduled.")}>Accept time</Button>
            {!formOpen && <Button variant="secondary" disabled={disabled} onPress={() => setFormOpen(true)}>Propose another time</Button>}
          </div>}
        </> : <Text>No time proposed yet.</Text>}
        {(!proposal || formOpen) && <form onSubmit={propose} className="cs-stack" aria-label="Propose a time">
          <Text>Times use your device time zone: {Intl.DateTimeFormat().resolvedOptions().timeZone}.</Text>
          <fieldset disabled={disabled} className="cs-fieldset cs-grid">
            <label className="cs-field">Start date and time<input name="startsAt" type="datetime-local" required /></label>
            <label className="cs-field">End date and time<input name="endsAt" type="datetime-local" required /></label>
          </fieldset>
          <Text>Sending a proposal doesn’t book a court.</Text>
          <div className="cs-row cs-cta"><Button type="submit" disabled={disabled}>Send proposal</Button>
            <Link href="/book" className="cs-link cs-action">Book a court</Link></div>
        </form>}
      </>}
    </Panel>
    <Panel>
      <Text variant="heading">Match result</Text>
      <div role="status">
        {match.status === "awaiting_confirmation" && <Text>Waiting for confirmation</Text>}
        {match.status === "disputed" && <Text>Score disputed. This result doesn’t count while it’s in review.</Text>}
        {match.result?.resolution === "authorized_review" && <Text>Verified after review</Text>}
        {match.result?.resolution === "dual_confirmation" && <Text>Score confirmed by both players.</Text>}
        {match.result?.resolution === "forfeit" && <Text>Resolved by forfeit.</Text>}
        {forfeitWinner && <div><Text>Winner: {forfeitWinner.displayName}</Text></div>}
      </div>
      {otherReport && canRespond && <Text>Submitted score: {scoreText(otherReport.sets)}</Text>}
      {ownReport && match.status === "awaiting_confirmation" && <Text>Your submitted score: {scoreText(ownReport.sets)}</Text>}
      {!!match.result?.sets.length && <Text>Verified score: {scoreText(match.result.sets)}</Text>}
      {!match.scoreReports.length && !match.result && <Text>No score submitted.</Text>}
      {canRespond && otherReport && <>
        <div className="cs-row cs-cta"><Button disabled={disabled} onPress={() => setConfirming(true)}>Confirm score</Button>
          {!disputing && <Button variant="secondary" disabled={disabled} onPress={() => setDisputing(true)}>Dispute score</Button>}</div>
        <Modal open={confirming} onClose={() => { if (!write.busy) setConfirming(false); }} title="Confirm this score?">
          <div className="cs-stack">
            <Text>{match.playerA.displayName} – {match.playerB.displayName}: {scoreText(otherReport.sets)}</Text>
            <Feedback loading={write.busy ? "Confirming score…" : undefined} error={feedback.error} />
            <div className="cs-cta"><Button disabled={disabled} onPress={() => report(otherReport.sets)}>Confirm score</Button></div>
          </div>
        </Modal>
      </>}
      {(canReport || (canRespond && disputing)) && <ScoreEditor match={match} dispute={disputing ? otherReport?.sets : undefined}
        disabled={disabled} onReport={report} />}
    </Panel>
    {!confirming && <Feedback loading={write.busy ? "Saving match…" : undefined} {...feedback} />}
    {needsRefresh && <div className="cs-cta"><Button variant="secondary" onPress={() => void refresh()}>Refresh match</Button></div>}
  </>;
}

function ScoreEditor({ match, disabled, dispute, onReport }: {
  match: SinglesMatch; disabled: boolean; dispute?: MatchSetScore[]; onReport: (sets: MatchSetScore[]) => void;
}) {
  const [values, setValues] = useState([["", ""]]);
  const [error, setError] = useState("");
  const complete = values.every((set) => set.every((value) => value !== ""));
  const sets = values.map(([a, b]) => ({ playerAGames: Number(a), playerBGames: Number(b) }));
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !complete) return;
    if (dispute && scoreText(dispute) === scoreText(sets)) {
      setError("Enter a different score to dispute the result.");
      return;
    }
    setError("");
    onReport(sets);
  }
  return <form className="cs-stack" aria-label={dispute ? "Enter disputed score" : "Enter match score"} onSubmit={submit}>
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
    <Feedback error={error} />
    <div className="cs-row cs-cta">
      {values.length < 5 && <Button variant="secondary" disabled={disabled} onPress={() => setValues([...values, ["", ""]])}>Add set</Button>}
      {values.length > 1 && <Button variant="ghost" disabled={disabled} onPress={() => setValues(values.slice(0, -1))}>Remove last set</Button>}
      <Button type="submit" disabled={disabled || !complete}>{dispute ? "Submit different score" : "Submit score"}</Button>
    </div>
  </form>;
}
