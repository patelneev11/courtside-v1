import { useCallback, useRef, useState } from "react";
import { Text as NativeText, TextInput } from "react-native";
import { Badge, Button, Card, Text } from "@courtside/ui/native";
import { acceptSchedule, getMatch, proposeSchedule, reportScore, type MatchSetScore, type SinglesMatch } from "../api/play";
import { AuthInput } from "./AuthInput";
import { ageRestricted, code, competitionNotice, displayTime, matchStatus, opponent, usePlayRead, usePlayWrite } from "./play-data";
import { focusPlayTarget, PlayColumn, PlayError, PlayStatus } from "./PlayControls";
import { RouteHeading } from "./RouteHeading";
import { SafetyActions } from "./SafetyActions";

const unavailable = "This match is unavailable.";
const localTime = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function timestamp(value: string, zone: string) {
  const local = value.trim().replace(" ", "T");
  const utc = new Date(`${local}:00Z`);
  if (!localTime.test(value.trim()) || !Number.isFinite(+utc) || utc.toISOString().slice(0, 16) !== local) return null;
  return `${local}:00${zone}`;
}

function ScheduleForm({ busy, onSend }: {
  busy: boolean; onSend: (body: { startsAt: string; endsAt: string; bookingId?: string }) => void;
}) {
  const [starts, setStarts] = useState("");
  const [ends, setEnds] = useState("");
  const [zone, setZone] = useState("");
  const [booking, setBooking] = useState("");
  const [invalid, setInvalid] = useState<"start" | "end" | "zone" | "booking">();
  const startRef = useRef<TextInput>(null);
  const endRef = useRef<TextInput>(null);
  const zoneRef = useRef<TextInput>(null);
  const bookingRef = useRef<TextInput>(null);

  function send() {
    const offset = zone.trim().toUpperCase();
    const startsAt = timestamp(starts, offset);
    const endsAt = timestamp(ends, offset);
    const bookingId = booking.trim();
    if (!startsAt) { setInvalid("start"); startRef.current?.focus(); return; }
    if (!endsAt || ends.trim() <= starts.trim()) { setInvalid("end"); endRef.current?.focus(); return; }
    if (!/^(Z|[+-](0\d|1\d|2[0-3]):[0-5]\d)$/.test(offset)) { setInvalid("zone"); zoneRef.current?.focus(); return; }
    if (bookingId && !uuid.test(bookingId)) { setInvalid("booking"); bookingRef.current?.focus(); return; }
    setInvalid(undefined);
    onSend({ startsAt, endsAt, ...(bookingId ? { bookingId } : {}) });
  }
  return <PlayColumn>
    <Text>A proposal doesn't reserve a court or change an agreed time. Use Book separately to reserve a court.</Text>
    <AuthInput label="Start date and time" ref={startRef} required helperText="YYYY-MM-DD HH:MM (24-hour time)" value={starts}
      error={invalid === "start" ? "Enter a valid start date and time." : undefined} onChangeText={setStarts} disabled={busy} />
    <AuthInput label="End date and time" ref={endRef} required helperText="YYYY-MM-DD HH:MM (24-hour time)" value={ends}
      error={invalid === "end" ? "Enter a valid end date and time after the start." : undefined} onChangeText={setEnds} disabled={busy} />
    <AuthInput label="Time zone (UTC offset)" ref={zoneRef} required helperText="For example, -05:00 or Z for UTC." value={zone}
      error={invalid === "zone" ? "Enter a UTC offset for the proposed time." : undefined} onChangeText={setZone} disabled={busy} />
    <AuthInput label="Court booking ID (optional)" ref={bookingRef} helperText="Use your own confirmed court booking that covers this time."
      value={booking} error={invalid === "booking" ? "Enter a valid court booking ID." : undefined} onChangeText={setBooking} disabled={busy} />
    <Button loading={busy} onPress={send}>{busy ? "Sending proposal" : "Send proposal"}</Button>
  </PlayColumn>;
}

function Sets({ sets, match }: { sets: MatchSetScore[]; match: SinglesMatch }) {
  return <>{sets.map((set, index) => <Text key={index}>Set {index + 1}: {match.playerA.displayName} {set.playerAGames}, {match.playerB.displayName} {set.playerBGames}</Text>)}</>;
}

type ScoreDraft = Record<keyof MatchSetScore, string>;
const emptySet: ScoreDraft = { playerAGames: "", playerBGames: "" };
function ScoreForm({ match, busy, onSubmit }: { match: SinglesMatch; busy: boolean; onSubmit: (sets: MatchSetScore[]) => void }) {
  const [sets, setSets] = useState<ScoreDraft[]>([emptySet]);
  const [review, setReview] = useState<MatchSetScore[]>();
  const [invalid, setInvalid] = useState<string>();
  const fields = useRef<Record<string, TextInput | null>>({});

  function doReview() {
    for (const [index, set] of sets.entries()) {
      for (const key of ["playerAGames", "playerBGames"] as const) {
        const value = set[key].trim();
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
          setInvalid(`${index} ${key}`);
          fields.current[`${index} ${key}`]?.focus();
          return;
        }
      }
    }
    setInvalid(undefined);
    setReview(sets.map(({ playerAGames, playerBGames }) => ({ playerAGames: Number(playerAGames), playerBGames: Number(playerBGames) })));
  }

  if (review) return <Card><PlayColumn>
    <RouteHeading variant="subheading">Review your score</RouteHeading>
    <Sets sets={review} match={match} />
    <Button variant="secondary" disabled={busy} onPress={() => setReview(undefined)}>Edit score</Button>
    <Button loading={busy} onPress={() => onSubmit(review)}>{busy ? "Submitting score" : "Submit score"}</Button>
  </PlayColumn></Card>;
  return <PlayColumn>
    {sets.map((set, index) => <Card key={index}><PlayColumn>
      <Text variant="subheading">Set {index + 1}</Text>
      {(["playerAGames", "playerBGames"] as const).map((key) => {
        const field = `${index} ${key}`;
        const player = key === "playerAGames" ? match.playerA : match.playerB;
        return <AuthInput key={key} label={`Set ${index + 1}: ${player.displayName} (${key === "playerAGames" ? "player A" : "player B"}) games`}
          ref={(node) => { fields.current[field] = node; }} required type="number" value={set[key]} onChangeText={(value) => {
            setSets((current) => current.map((entry, i) => i === index ? { ...entry, [key]: value } : entry));
          }} error={invalid === field ? "Enter a whole number of games, zero or more." : undefined} />;
      })}
    </PlayColumn></Card>)}
    {sets.length < 5 && <Button variant="secondary" onPress={() => setSets([...sets, emptySet])}>Add a set</Button>}
    {sets.length > 1 && <Button variant="ghost" onPress={() => setSets(sets.slice(0, -1))}>Remove last set</Button>}
    <Button onPress={doReview}>Review score</Button>
  </PlayColumn>;
}

export function MatchScreen({ token, userId, id, onBack, onChange, onBlocked, onRestricted, initialResult = false, safetyRevision }: {
  token: string; userId: string; id: string; onBack: () => void; onChange: (match?: SinglesMatch) => void; onBlocked: () => void; onRestricted: () => void;
  initialResult?: boolean; safetyRevision?: number;
}) {
  const read = useCallback(() => getMatch(token, id), [token, id]);
  const current = usePlayRead(read, safetyRevision);
  const write = usePlayWrite();
  const [resultView, setResultView] = useState(initialResult);
  const [anotherTime, setAnotherTime] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [hidden, setHidden] = useState(false);
  const heading = useRef<NativeText>(null);
  const match = hidden ? undefined : current.data;
  const proposal = match?.scheduleProposal;
  const open = match?.status === "unscheduled" || match?.status === "scheduled";
  const canReport = match && !match.scoreReports.some((report) => report.reportedByUserId === userId) &&
    (match.status === "awaiting_confirmation" || (match.status === "scheduled" && match.scheduledEndsAt && Date.parse(match.scheduledEndsAt) <= Date.now()));
  const resultMessage = match?.result?.resolution === "dual_confirmation" ? "Both score reports match"
    : match?.result?.resolution === "authorized_review" ? "Verified after review" : undefined;

  function save(identity: string, request: (key: string) => Promise<SinglesMatch>, message: (next: SinglesMatch) => string) {
    setError(undefined);
    void write.run(identity, async (key) => {
      const next = await request(key);
      if (resultView) focusPlayTarget(heading.current);
      current.replace(next);
      setAnotherTime(false);
      setNotice(message(next));
      onChange(next);
    }, (cause) => {
      if (ageRestricted(cause)) onRestricted();
      else if (code(cause) === "MATCH_NOT_FOUND") { focusPlayTarget(heading.current); setHidden(true); onChange(); }
      else if (code(cause) === "MATCH_STATE_CONFLICT") {
        focusPlayTarget(heading.current);
        setAnotherTime(false);
        current.retry();
        onChange();
        setError(resultView ? "The match changed. Review its current status." : "The match time changed. Review the latest time.");
      } else setError(code(cause) === "VALIDATION_ERROR" ? (resultView ? "Check the entered score and try again." : "Check the proposed time and booking and try again.")
        : "We couldn't save the match. Try again.");
    });
  }

  return <PlayColumn>
    <RouteHeading key={String(resultView)} focusRef={heading}>{resultView ? "Match result" : "Schedule match"}</RouteHeading>
    <Button variant="ghost" disabled={write.busy} onPress={onBack}>Back to Play</Button>
    <PlayStatus>{current.loading ? (resultView ? "Loading score…" : "Loading match…") : notice}</PlayStatus>
    {hidden || code(current.error) === "MATCH_NOT_FOUND" ? <PlayError>{unavailable}</PlayError>
      : ageRestricted(current.error) ? <PlayError>{competitionNotice}</PlayError>
        : !!current.error && <PlayError onRetry={current.retry}>{resultView ? "We couldn't load the score." : "We couldn't load the match."}</PlayError>}
    {error && !hidden && <PlayError focus>{error}</PlayError>}
    {match && <PlayColumn>
      <Card><PlayColumn>
        <Text variant="subheading">{opponent(match, userId)}</Text>
        <Badge>{matchStatus[match.status]}</Badge>
        {!resultView && match.scheduledStartsAt && <Text>Agreed start: {displayTime(match.scheduledStartsAt)}</Text>}
        {!resultView && match.scheduledEndsAt && <Text>Agreed end: {displayTime(match.scheduledEndsAt)}</Text>}
      </PlayColumn></Card>
      <Button variant="secondary" disabled={write.busy} onPress={() => { setNotice(undefined); setError(undefined); setResultView(!resultView); }}>
        {resultView ? "Schedule match" : "Match result"}
      </Button>
      {resultView ? <>
        {resultMessage && <Text>{resultMessage}</Text>}
        {match.status === "confirmed" && match.result && <Sets sets={match.result.sets} match={match} />}
        {match.status === "forfeited" && <Text>This match does not count for Courtside Elo.</Text>}
        {open && <Text>No score submitted.</Text>}
        {canReport && <ScoreForm match={match} busy={write.busy} onSubmit={(sets) => {
          save(JSON.stringify(sets), (key) => reportScore(token, id, sets, key), (next) => next.result?.resolution === "dual_confirmation"
            ? "Both score reports match" : matchStatus[next.status]);
        }} />}
      </> : <>
        {proposal ? <Card><PlayColumn>
          <Text variant="subheading">{proposal.proposedByUserId === userId ? "Your proposed time" : "Opponent's proposed time"}</Text>
          <Text>Proposed start: {displayTime(proposal.startsAt)}</Text>
          <Text>Proposed end: {displayTime(proposal.endsAt)}</Text>
          {open && proposal.proposedByUserId !== userId && <Button loading={write.busy} onPress={() => {
            save(proposal.id, (key) => acceptSchedule(token, id, proposal.id, key), () => "Time accepted.");
          }}>{write.busy ? "Accepting time" : "Accept time"}</Button>}
          {open && !anotherTime && <Button variant="secondary" disabled={write.busy} onPress={() => setAnotherTime(true)}>Propose another time</Button>}
        </PlayColumn></Card> : open && !match.scheduledStartsAt && <Text>No time proposed yet.</Text>}
        {open && (!proposal || anotherTime) && <ScheduleForm busy={write.busy} onSend={(body) => {
          save(JSON.stringify(body), (key) => proposeSchedule(token, id, body, key), () => "Proposal sent. Waiting for your opponent.");
        }} />}
      </>}
    </PlayColumn>}
    <SafetyActions token={token} target={match ? { kind: "match", id } : undefined}
      onBlocked={() => { setHidden(true); setNotice(undefined); onBlocked(); }}
      onUnavailable={() => { setHidden(true); setNotice(undefined); onChange(); }} />
  </PlayColumn>;
}
