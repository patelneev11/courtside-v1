import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Platform, View } from "react-native";
import { Badge, Button, Input, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { checkIn, createRun, joinRun, leaveRun, listPartners, listRuns,
  type CourtRun, type Crowdedness, type CourtIssue, type LiveStatus, type PublicCourt, type RunFormat, type SurfaceCondition } from "../../api/public-courts";
import { Progress } from "../../design/components";
import { Card } from "../../design/glass";
import { bookingKey } from "../booking-attempt";
import { zonedInstant } from "../class-form";
import { code, usePlayRead } from "../play-data";
import { PlayError } from "../PlayControls";
import { badges, courtCount, matchesPlayer, words, type PlayerFilters } from "./court-facts";

function localTime(value: string, timeZone?: string) {
  return new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone });
}

function Choices<T extends string>({ label, options, value, onChange }: {
  label: string; options: readonly T[]; value?: T | readonly T[]; onChange: (value: T) => void;
}) {
  return (
    <View style={{ gap: spacing.xs }}>
      <Text variant="label">{label}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
        {options.map((option) => {
          const selected = Array.isArray(value) ? value.includes(option) : value === option;
          return <Button key={option} variant={selected ? "primary" : "secondary"} onPress={() => onChange(option)}
            accessibilityLabel={`${label}: ${words(option)}${selected ? ", selected" : ""}`}>{words(option)}</Button>;
        })}
      </View>
    </View>
  );
}

const coarse = (value: number) => Math.round(value * 100) / 100;

function position() {
  return new Promise<{ lat: number; lng: number }>((resolve, reject) => navigator.geolocation.getCurrentPosition(
    ({ coords }) => resolve({ lat: coarse(coords.latitude), lng: coarse(coords.longitude) }), reject,
    { enableHighAccuracy: false, timeout: 10_000 }));
}

function CheckInForm({ token, court, onSaved }: { token: string; court: PublicCourt; onSaved: (status: LiveStatus | null) => void }) {
  const [open, setOpen] = useState(false);
  const [openCourts, setOpenCourts] = useState("");
  const [wait, setWait] = useState("");
  const [condition, setCondition] = useState<SurfaceCondition>();
  const [crowd, setCrowd] = useState<Crowdedness>();
  const [issues, setIssues] = useState<CourtIssue[]>([]);
  const [message, setMessage] = useState<string>();
  const [busy, setBusy] = useState(false);
  // Bumped on cancel and unmount, so a location that arrives late is never sent.
  const attempts = useRef(0);
  useEffect(() => () => { attempts.current++; }, []);
  // The proximity check needs device location, which the native apps don't have a module for yet.
  if (Platform.OS !== "web") return <Text variant="caption">Check in from Courtside on the web. In-app check-ins are coming.</Text>;
  if (!open) return <>
    {message && <View accessibilityLiveRegion="polite"><Text>{message}</Text></View>}
    <Button variant="secondary" onPress={() => { setOpen(true); setMessage(undefined); }}>Check in</Button>
  </>;
  const count = Number(openCourts), minutes = Number(wait);
  const ready = openCourts !== "" && Number.isInteger(count) && count >= 0 && count <= court.courtCount &&
    wait !== "" && Number.isInteger(minutes) && minutes >= 0 && !!condition && !!crowd;

  async function submit() {
    setBusy(true);
    setMessage(undefined);
    const attempt = ++attempts.current;
    try {
      const proximity = await position();
      if (attempt !== attempts.current) return;
      const status = await checkIn(token, court.id, { openCourts: count, waitMinutes: minutes, surfaceCondition: condition!,
        crowdedness: crowd!, courtIssues: issues }, proximity, bookingKey());
      onSaved(status);
      setOpen(false);
      setMessage("Check-in saved.");
    } catch (error) {
      if (attempt !== attempts.current) return;
      setMessage(code(error) ? (error as Error).message : "We need your location once to confirm you're near the park.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: spacing.md }}>
      <Input label={`Open courts (0 to ${court.courtCount})`} value={openCourts} onChangeText={setOpenCourts} />
      <Input label="Wait in minutes" value={wait} onChangeText={setWait} />
      <Choices label="Surface" options={["dry", "damp", "wet", "unplayable"] as const} value={condition} onChange={setCondition} />
      <Choices label="Crowd" options={["empty", "light", "moderate", "busy", "full"] as const} value={crowd} onChange={setCrowd} />
      <Choices label="Issues" options={["cracked", "nets_damaged", "nets_missing", "lights_out", "standing_water"] as const} value={issues}
        onChange={(issue) => setIssues(issues.includes(issue) ? issues.filter((item) => item !== issue) : [...issues, issue])} />
      <Text variant="caption">Submitting shares your location once, rounded to about 1 km, to confirm you're nearby. It isn't stored.</Text>
      {message && <View accessibilityRole="alert"><Text>{message}</Text></View>}
      <Button disabled={!ready || busy} onPress={submit}>Share location and submit</Button>
      <Button variant="ghost" onPress={() => { attempts.current++; setBusy(false); setOpen(false); }}>Cancel</Button>
    </View>
  );
}

function Conditions({ status, court }: { status: LiveStatus | null; court: PublicCourt }) {
  if (!status) return <View style={{ gap: spacing.xs }}>
    <Text variant="label">No recent check-ins</Text>
    <Text>Court availability and conditions haven't been reported.</Text>
  </View>;
  return (
    <View style={{ gap: spacing.xs }}>
      <Text variant="label">{status.isStale ? "Older player report" : "Player-reported now"}</Text>
      <Text>{status.openCourts} of {courtCount(court.courtCount)} open · {status.waitMinutes} min wait</Text>
      <Text>{words(status.surfaceCondition)} surface · {words(status.crowdedness)}</Text>
      {!!status.courtIssues.length && <Text>Reported: {status.courtIssues.map(words).join(", ")}</Text>}
      <Text variant="caption">{status.checkInCountLast60m} check-ins in the last hour · updated {localTime(status.lastCheckInAt, court.timezone)}</Text>
    </View>
  );
}

function spots(run: CourtRun) {
  const left = run.maxPlayers - run.joinedCount;
  return run.status === "full" || left <= 0 ? "Full" : `${left} ${left === 1 ? "spot" : "spots"} left`;
}

function Sessions({ token, court }: { token: string; court: PublicCourt }) {
  const read = useCallback(() => listRuns(token, court.id), [token, court.id]);
  const runs = usePlayRead(read);
  const [starting, setStarting] = useState(false);
  const [format, setFormat] = useState<RunFormat>("singles");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [message, setMessage] = useState<string>();
  const [busy, setBusy] = useState(false);
  // The typed time is the park's, wherever the player's device is.
  const instant = zonedInstant(date, time, court.timezone ?? "America/Chicago");
  const startsAt = instant ? new Date(instant) : undefined;
  const valid = !!startsAt && startsAt.getTime() > Date.now();

  async function write(action: () => Promise<string>) {
    setBusy(true);
    setMessage(undefined);
    try {
      setMessage(await action());
    } catch (error) {
      setMessage(code(error) ? (error as Error).message : "That didn't go through. Try again.");
    } finally {
      setBusy(false);
      runs.retry();
    }
  }

  return (
    <View style={{ gap: spacing.md }}>
      <Text variant="subheading">Play at this park</Text>
      {runs.loading ? <Text>Loading sessions…</Text>
        : runs.error || !runs.data ? <PlayError onRetry={runs.retry}>We couldn't load sessions.</PlayError>
          : runs.data.length ? runs.data.filter((run) => run.status === "open" || run.status === "full").map((run) =>
            <View key={run.id} style={{ gap: spacing.sm }}>
              <Text variant="label">{words(run.format)} · {localTime(run.startsAt, court.timezone)}</Text>
              <Progress label={`${spots(run)} · ${run.joinedCount} of ${run.maxPlayers} joined`} value={run.joinedCount / run.maxPlayers * 100} />
              {!!run.waitlistCount && <Text variant="caption">{run.waitlistCount} on the waitlist</Text>}
              {run.myStatus === "not_joined"
                ? <Button disabled={busy} onPress={() => write(async () =>
                  (await joinRun(token, court.id, run.id, bookingKey())).myStatus === "waitlisted" ? "You're on the waitlist." : "Session joined.")}>
                  {spots(run) === "Full" ? "Join waitlist" : "Join session"}
                </Button>
                : <Button variant="secondary" disabled={busy} onPress={() => write(async () => { await leaveRun(token, court.id, run.id); return "You left the session."; })}>
                  {run.myStatus === "waitlisted" ? "Leave waitlist" : "Leave session"}
                </Button>}
            </View>) : <Text>No sessions planned yet.</Text>}
      {starting ? <View style={{ gap: spacing.md }}>
        <Choices label="Format" options={court.maxGroupRunPlayers ? ["singles", "doubles", "group"] as const : ["singles", "doubles"] as const}
          value={format} onChange={setFormat} />
        <Input label="Date (YYYY-MM-DD)" value={date} onChangeText={setDate} />
        <Input label="Start time (HH:MM, 24-hour)" value={time} onChangeText={setTime} />
        <Button disabled={!valid || busy} onPress={() => write(async () => {
          await createRun(token, court.id, { format, maxPlayers: format === "singles" ? 2 : format === "doubles" ? 4 : court.maxGroupRunPlayers!,
            startsAt: startsAt!.toISOString(), endsAt: new Date(startsAt!.getTime() + 3_600_000).toISOString() }, bookingKey());
          setStarting(false);
          return "Session created.";
        })}>Create 1-hour session</Button>
        <Button variant="ghost" onPress={() => setStarting(false)}>Cancel</Button>
      </View> : <Button variant="secondary" onPress={() => setStarting(true)}>Start a session</Button>}
      {message && <View accessibilityLiveRegion="polite"><Text>{message}</Text></View>}
      <Text variant="caption">Sessions don't reserve a court.</Text>
    </View>
  );
}

function Partners({ token, court, players }: { token: string; court: PublicCourt; players: PlayerFilters }) {
  const read = useCallback(() => listPartners(token, court.id), [token, court.id]);
  const partners = usePlayRead(read);
  const shown = partners.data?.filter((player) => matchesPlayer(player, players));
  return (
    <View style={{ gap: spacing.sm }}>
      <Text variant="subheading">Find a partner</Text>
      <Text variant="caption">Matched by playstyle and UTR or Courtside Elo.</Text>
      {partners.loading ? <Text>Loading players…</Text>
        : partners.error || !partners.data ? <PlayError onRetry={partners.retry}>We couldn't load players.</PlayError>
          : shown!.length ? shown!.map((player) => <View key={player.playerId} style={{ gap: spacing.xs }}>
            <Text variant="label">{player.displayName}</Text>
            <Text variant="caption">{[player.playstyle && words(player.playstyle),
              player.courtsideRating !== undefined && `Elo ${Math.round(player.courtsideRating)}`,
              player.selfReportedUtr !== undefined && `UTR ${player.selfReportedUtr}`].filter(Boolean).join(" · ")}</Text>
          </View>) : <Text>{partners.data.length ? "No players match those filters." : "No matching players yet."}</Text>}
    </View>
  );
}

export function CourtDetail({ token, court, live, eligible, players, onStatus, onClose }: {
  token: string; court: PublicCourt; live: boolean; eligible: boolean; players: PlayerFilters;
  onStatus: (status: LiveStatus | null) => void; onClose: () => void;
}) {
  return (
    <Card>
      <View style={{ gap: spacing.md }}>
        <Text variant="heading">{court.parkName}</Text>
        <Text>{[court.neighborhood, courtCount(court.courtCount), "Chicago Park District"].filter(Boolean).join(" · ")}</Text>
        <Button onPress={() => void Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${court.lat},${court.lng}`)}>Get directions</Button>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
          {badges(court).map((badge) => <Badge key={badge} variant="neutral">{badge}</Badge>)}
        </View>
        <View style={{ gap: spacing.xs }}>
          <Text>Surface: {court.surface ? words(court.surface) : "Not listed"}</Text>
          <Text>Venue: {court.venueType ? words(court.venueType) : "Not listed"}</Text>
          <Text>Lights: {court.lit === null ? "Not listed" : court.lit ? `Yes${court.lightsOffLocalTime ? `, off at ${court.lightsOffLocalTime}` : ""}` : "No"}</Text>
          <Text>Access: {court.access ? words(court.access) : "Not listed"}</Text>
        </View>
        {live ? <>
          <Conditions status={court.liveStatus} court={court} />
          {eligible && <>
            <CheckInForm token={token} court={court} onSaved={onStatus} />
            <Sessions token={token} court={court} />
            <Partners token={token} court={court} players={players} />
          </>}
        </> : <Text variant="caption">Live conditions, check-ins and sessions aren't available on this server yet.</Text>}
        <Button variant="ghost" onPress={onClose}>Close</Button>
      </View>
    </Card>
  );
}
