"use client";

import { Button, Text } from "@courtside/ui/web";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { publicCourtActivity as activity } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import {
  courtConditions, courtCrowding, courtFormats, courtIssues, courtPlaystyles, getPublicCourt, partnerFormats, ratingSharing,
  type CreatePublicCourtRunInput, type MatchmakingCriteria, type PublicCourt, type PublicCourtLiveStatus,
  type PublicCourtMatchmakingPreferences, type PublicCourtRun,
} from "@/lib/public-courts";
import { useAccount } from "./AppShell";
import { collect, Feedback, Panel, useResource } from "./Phase2";

const label = (value: string) => value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");
const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });
const date = (value: string) => <time dateTime={value}>{dateTime.format(new Date(value))}</time>;
const options = (values: readonly string[]) => values.map((value) => <option key={value} value={value}>{label(value)}</option>);
const ratingLabels = { none: "None", courtside_elo: "Courtside Elo", self_reported_utr: "Self-reported UTR", both: "Both ratings" };
const adultOnly = "Live court activity is available to age-verified adult players only.";

function errorMessage(error: unknown, fallback: string) {
  if (!(error instanceof AuthError)) return fallback;
  if (error.status === 401) return "Your session expired. Sign in again.";
  switch (error.code) {
    case "AGE_INELIGIBLE": case "FORBIDDEN": return adultOnly;
    case "COURT_PROXIMITY_REQUIRED": return "Check in within 2 km of this court.";
    case "CONSENT_REQUIRED": return "Allow the one-time proximity check before submitting.";
    case "CSRF_INVALID": return "Your session could not be verified. Sign in again and retry.";
    case "RATE_LIMITED": return "Too many requests. Wait a moment and try again.";
    case "PUBLIC_COURT_RUN_CLOSED": return "This run is closed and no longer accepting players.";
    case "PUBLIC_COURT_RUN_NOT_FOUND": return "This run is no longer available.";
    case "VALIDATION_ERROR": return "Check the details and try again.";
    default: return fallback;
  }
}

export function LiveCourtStatus({ status }: { status: PublicCourtLiveStatus | null }) {
  if (!status) return <Text>No recent check-ins.</Text>;
  return <>
    <Text>{status.isStale ? "Stale check-in report." : "Recent check-in estimates (not guaranteed)."} </Text>
    <dl className="cs-court-status">
      <div><dt>Estimated open courts</dt><dd>{status.openCourts}</dd></div>
      <div><dt>Estimated wait</dt><dd>{status.waitMinutes} min</dd></div>
      <div><dt>Surface condition</dt><dd>{label(status.surfaceCondition)}</dd></div>
      <div><dt>Court issues</dt><dd>{status.courtIssues?.map(label).join(", ") || "None reported"}</dd></div>
      <div><dt>Crowdedness</dt><dd>{status.crowdedness ? label(status.crowdedness) : "Not reported"}</dd></div>
      <div><dt>Check-ins in the last hour</dt><dd>{status.checkInCountLast60m ?? "Not reported"}</dd></div>
      <div><dt>Last report (approximate)</dt><dd>{status.lastCheckInAt ? date(status.lastCheckInAt) : "Not reported"}</dd></div>
    </dl>
  </>;
}

function locate() {
  return new Promise<{ lat: number; lng: number }>((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error("Location isn’t available on this device."));
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      resolve({ lat: Math.round(coords.latitude * 100) / 100, lng: Math.round(coords.longitude * 100) / 100 });
    }, ({ code }) => reject(new Error(code === 1 ? "Location access was denied. Enable it in your browser and try again." :
      "Your location couldn’t be found. Try again near the court.")), { timeout: 10_000, maximumAge: 0 });
  });
}

function CheckIn({ court, update }: { court: PublicCourt; update: (status: PublicCourtLiveStatus | null) => void }) {
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const mounted = useRef(false);
  const checkInKey = useRef<string>(undefined);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!consent || busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setConsent(false);
    setStatus("");
    setError("");
    try {
      const proximity = await locate().catch((error: Error) => {
        setError(error.message);
        return undefined;
      });
      if (!proximity || !mounted.current) return;
      const note = String(form.get("note") ?? "").trim();
      const result = await activity.checkIn(court.id, {
        openCourts: Number(form.get("openCourts")), waitMinutes: Number(form.get("waitMinutes")),
        surfaceCondition: form.get("condition") as (typeof courtConditions)[number],
        courtIssues: form.getAll("issues") as (typeof courtIssues)[number][],
        crowdedness: form.get("crowding") as (typeof courtCrowding)[number],
        ...(note && { note }), proximityConsent: true, proximity,
      }, checkInKey.current ??= crypto.randomUUID());
      checkInKey.current = undefined;
      update(result.liveStatus);
      setStatus("Check-in submitted.");
    } catch (error) { setError(errorMessage(error, "We couldn’t submit your check-in. Try again.")); }
    finally { setBusy(false); }
  }

  return <form className="cs-stack cs-court-form" onSubmit={submit} aria-label="Court check-in"
    onChange={(event) => { if (event.target instanceof HTMLElement && event.target.hasAttribute("name")) checkInKey.current = undefined; }}>
    <fieldset disabled={busy}>
      <legend>Report court conditions</legend>
      <div className="cs-court-fields">
        <label>Open courts<input name="openCourts" type="number" required min={0} max={Math.min(court.courtCount, 100)} /></label>
        <label>Wait in minutes<input name="waitMinutes" type="number" required min={0} max={240} /></label>
        <label>Surface condition<select name="condition" required defaultValue=""><option value="" disabled>Select condition</option>{options(courtConditions)}</select></label>
        <label>Crowdedness<select name="crowding" required defaultValue=""><option value="" disabled>Select crowdedness</option>{options(courtCrowding)}</select></label>
      </div>
      <fieldset><legend>Court issues (optional)</legend>
        <div className="cs-cta">{courtIssues.map((issue) => <label className="cs-check" key={issue}><input type="checkbox" name="issues" value={issue} />{label(issue)}</label>)}</div>
      </fieldset>
      <label>Private note (optional)<textarea name="note" maxLength={160} /></label>
      <label className="cs-check"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
        Allow a one-time location check to verify I’m within 2 km. Courtside sends only my rounded coordinates.</label>
      <div><Button type="submit" loading={busy} disabled={!consent}>Submit check-in</Button></div>
    </fieldset>
    <Feedback loading={busy ? "Checking proximity and submitting…" : undefined} error={error} status={status} />
  </form>;
}

function readRange(data: FormData, name: string, lower: number, upper: number) {
  const min = data.get(`${name}Min`), max = data.get(`${name}Max`);
  if (!min && !max) return;
  if (!min || !max || Number(min) < lower || Number(max) > upper || Number(min) > Number(max)) {
    throw new Error(`Set both ${name} bounds between ${lower} and ${upper}, with the minimum first.`);
  }
  return { min: Number(min), max: Number(max) };
}

function Runs({ court, selectedRunId, selectRun }: {
  court: PublicCourt; selectedRunId?: string; selectRun: (run: PublicCourtRun) => void;
}) {
  const runs = useResource(() => collect((cursor) => activity.listRuns(court.id, { cursor })), court.id);
  const [format, setFormat] = useState<CreatePublicCourtRunInput["format"]>("singles");
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [results, setResults] = useState<Record<string, Awaited<ReturnType<typeof activity.createRun>>>>({});
  const createKey = useRef<string>(undefined);
  const joinKeys = useRef(new Map<string, string>());
  const cap = court.maxGroupRunPlayers;
  const upcoming = [...new Map([...(runs.data ?? []).map((run) => [run.id, run] as const), ...Object.entries(results)]).values()]
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));

  async function changeRun(action: () => Promise<Awaited<ReturnType<typeof activity.createRun>> | void>, key: string, message: string) {
    if (busy) return;
    setBusy(key);
    setError("");
    setStatus("");
    try {
      const result = await action();
      if (result) setResults((previous) => ({ ...previous, [result.id]: result }));
      else {
        setResults({});
        runs.retry();
      }
      setStatus(key !== "create" && result?.myStatus === "waitlisted" ? "You joined the waitlist." : message);
    } catch (error) { setError(errorMessage(error, "We couldn’t update the run. Try again.")); }
    finally { setBusy(undefined); }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const starts = new Date(String(form.get("start"))).getTime(), ends = new Date(String(form.get("end"))).getTime();
    const maxPlayers = format === "singles" ? 2 : format === "doubles" ? 4 : Number(form.get("capacity"));
    setStatus("");
    if (!Number.isFinite(starts) || starts <= Date.now() || !Number.isFinite(ends) || ends <= starts || ends - starts > 21_600_000) {
      setError("Choose a future start and an end within six hours of the start.");
      return;
    }
    if (format === "group" && (!cap || !Number.isInteger(maxPlayers) || maxPlayers < 2 || maxPlayers > cap)) {
      setError("Choose a group size within this court’s capacity.");
      return;
    }
    const criteria: MatchmakingCriteria = {};
    const playstyle = form.get("playstyle") as MatchmakingCriteria["playstyle"];
    if (playstyle) criteria.playstyle = playstyle;
    try {
      const elo = readRange(form, "Elo", 0, 4000), utr = readRange(form, "UTR", 1, 16.5);
      if (elo) criteria.eloRange = elo;
      if (utr) criteria.utrRange = utr;
    } catch (error) { setError((error as Error).message); return; }
    const input = { format, maxPlayers, startsAt: new Date(starts).toISOString(), endsAt: new Date(ends).toISOString(),
      ...(Object.keys(criteria).length && { matchmakingCriteria: criteria }) };
    void changeRun(async () => {
      const result = await activity.createRun(court.id, input, createKey.current ??= crypto.randomUUID());
      createKey.current = undefined;
      if (input.matchmakingCriteria) selectRun(result);
      return result;
    }, "create", "Run created.");
  }

  function join(runId: string) {
    return changeRun(async () => {
      const key = joinKeys.current.get(runId) ?? crypto.randomUUID();
      joinKeys.current.set(runId, key);
      const result = await activity.joinRun(court.id, runId, key);
      joinKeys.current.delete(runId);
      return result;
    }, runId, "You joined the run.");
  }

  return <Panel>
    <Text variant="subheading">Upcoming runs</Text>
    <Text>A run does not reserve a court.</Text>
    {runs.loading && <Text>Loading runs…</Text>}
    {!!runs.error && <><Feedback error={errorMessage(runs.error, "Runs couldn’t be loaded.")} />
      <div><Button variant="secondary" onPress={runs.retry}>Retry runs</Button></div></>}
    {!runs.loading && !runs.error && upcoming.length === 0 && <Text>No upcoming runs.</Text>}
    {upcoming.length > 0 && <ul className="cs-list cs-stack" aria-label="Court runs">{upcoming.map((run) => <li key={run.id}>
      <strong>{label(run.format)} · {label(run.status)}</strong>
      <div>{date(run.startsAt)} – {date(run.endsAt)}</div>
      <div>{run.joinedCount} / {run.maxPlayers} joined · {run.waitlistCount} on waitlist · {label(run.myStatus)}</div>
      <div><button type="button" className="cs-action cs-link" aria-pressed={run.id === selectedRunId}
        aria-label={`Matching players for ${label(run.format)} on ${dateTime.format(new Date(run.startsAt))}`}
        onClick={() => selectRun(run)}>Matching players</button></div>
      <div>{run.myStatus !== "not_joined" ? <Button variant="secondary" loading={busy === run.id} disabled={!!busy}
        onPress={() => void changeRun(async () => {
          await activity.leaveRun(court.id, run.id);
          joinKeys.current.delete(run.id);
        }, run.id, "You left the run.")}>Leave run</Button> :
        (run.status === "open" || run.status === "full") && <Button variant="secondary" loading={busy === run.id} disabled={!!busy}
          onPress={() => void join(run.id)}>
          {run.status === "full" ? "Join waitlist" : "Join run"}</Button>}</div>
    </li>)}</ul>}
    {!runs.error && !runs.loading && <form aria-label="Create run" className="cs-stack cs-court-form" onSubmit={create}
      onChange={() => { createKey.current = undefined; }}>
      <fieldset disabled={!!busy}><legend>Create a run</legend>
        <div className="cs-court-fields">
          <label>Format<select value={format} onChange={(event) => setFormat(event.target.value as typeof format)}>
            {options(courtFormats.filter((value) => value !== "group" || !!cap))}
          </select></label>
          <label>Maximum players<input type="number" name="capacity" min={2} max={format === "group" ? cap ?? undefined : undefined} required
            key={format} defaultValue={format === "doubles" ? 4 : 2} readOnly={format !== "group"} /></label>
          <label>Starts at (local time)<input name="start" type="datetime-local" required /></label>
          <label>Ends at (local time)<input name="end" type="datetime-local" required /></label>
        </div>
        <details><summary>Matchmaking criteria (optional)</summary>
          <div className="cs-court-fields">
            <label>Preferred playstyle<select name="playstyle" defaultValue=""><option value="">Any</option>{options(courtPlaystyles)}</select></label>
            {([["Elo", 0, 4000], ["UTR", 1, 16.5]] as const).flatMap(([name, min, max]) =>
              (["Min", "Max"] as const).map((bound) => <label key={name + bound}>{name} {bound.toLowerCase()}
                <input name={name + bound} type="number" min={min} max={max} step="any" /></label>))}
          </div>
        </details>
        <div><Button type="submit" loading={busy === "create"}>Create run</Button></div>
      </fieldset>
    </form>}
    <Feedback loading={busy ? "Updating runs…" : undefined} error={error} status={status} />
  </Panel>;
}

function Preferences({ courtId, initial, run, clearRun }: {
  courtId: string; initial: PublicCourtMatchmakingPreferences; run?: PublicCourtRun; clearRun: () => void;
}) {
  const [saved, setSaved] = useState(initial);
  const [optedIn, setOptedIn] = useState(initial.optedIn);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const partners = useResource(() => collect((cursor) => activity.findPartners(courtId, { cursor, runId: run?.id })),
    saved.optedIn ? JSON.stringify([courtId, run?.id]) : null);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const interestedCourtIds = saved.interestedCourtIds.filter((id) => id !== courtId);
    if (form.has("court")) interestedCourtIds.push(courtId);
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const next = await activity.savePreferences({
        optedIn, interestedCourtIds, sharePlaystyle: optedIn && form.has("playstyle"),
        shareRating: optedIn ? form.get("rating") as PublicCourtMatchmakingPreferences["shareRating"] : "none",
        preferredFormats: form.getAll("formats") as NonNullable<PublicCourtMatchmakingPreferences["preferredFormats"]>,
      });
      if (saved.optedIn && next.optedIn) partners.retry();
      setSaved(next);
      setOptedIn(next.optedIn);
      setStatus("Matchmaking preferences saved.");
    } catch (error) { setError(errorMessage(error, "We couldn’t save your preferences. Try again.")); }
    finally { setBusy(false); }
  }

  return <>
    <Text>Opt in to discover other players. Only the fields you choose to share will be shown along with your display name.</Text>
    <form aria-label="Matchmaking preferences" className="cs-stack cs-court-form" onSubmit={save}>
      <fieldset disabled={busy}>
        <legend>Sharing preferences</legend>
        <label className="cs-check"><input type="checkbox" checked={optedIn} onChange={(event) => setOptedIn(event.target.checked)} />Opt in to matchmaking</label>
        <label className="cs-check"><input name="court" type="checkbox" defaultChecked={saved.interestedCourtIds.includes(courtId)}
          disabled={!saved.interestedCourtIds.includes(courtId) && saved.interestedCourtIds.length >= 25} />I’m interested in this court</label>
        <label className="cs-check"><input name="playstyle" type="checkbox" disabled={!optedIn} defaultChecked={initial.sharePlaystyle} />Share my playstyle</label>
        <label>Share my rating<select name="rating" disabled={!optedIn} defaultValue={initial.shareRating}>
          {ratingSharing.map((value) => <option key={value} value={value}>{ratingLabels[value]}</option>)}
        </select></label>
        <fieldset><legend>Preferred formats</legend><div className="cs-cta">{partnerFormats.map((format) => <label key={format} className="cs-check">
          <input name="formats" value={format} type="checkbox" defaultChecked={initial.preferredFormats?.includes(format)} />{label(format)}</label>)}</div></fieldset>
        <div><Button type="submit" loading={busy}>Save matchmaking preferences</Button></div>
      </fieldset>
    </form>
    <Feedback loading={busy ? "Saving preferences…" : undefined} error={error} status={status} />
    {run && <div className="cs-row">
      <Text>Matching players for {label(run.format)} · {date(run.startsAt)}. {!saved.optedIn && "Opt in to see matches for this run."}</Text>
      <Button variant="secondary" onPress={clearRun}>Show all court partners</Button>
    </div>}
    {saved.optedIn && <>
      <Text variant="label">Hitting partners</Text>
      {partners.loading && <Text>Loading hitting partners…</Text>}
      {!!partners.error && <><Feedback error={errorMessage(partners.error, "Hitting partners couldn’t be loaded.")} />
        <div><Button variant="secondary" onPress={partners.retry}>Retry hitting partners</Button></div></>}
      {partners.data && (partners.data.length ? <ul className="cs-list cs-stack" aria-label="Hitting partners">
        {partners.data.map((partner) => <li key={partner.playerId}><strong>{partner.displayName}</strong>
          {partner.playstyle && <div>{label(partner.playstyle)}</div>}
          {partner.courtsideRating != null && <div>Courtside Elo: {partner.courtsideRating}</div>}
          {partner.selfReportedUtr != null && <div>Self-reported UTR: {partner.selfReportedUtr}</div>}
        </li>)}</ul> : <Text>{run ? "No hitting partners found for this run." : "No hitting partners found for this court."}</Text>)}
    </>}
  </>;
}

export function PublicCourtActivity({ court }: { court: PublicCourt }) {
  const account = useAccount();
  const eligible = !!account?.roles.includes("player") && !account.isMinor;
  const detail = useResource(() => getPublicCourt(court.id), court.id);
  const preferences = useResource(activity.getPreferences, detail.data && eligible ? account!.id : null);
  const restriction = preferences.error instanceof AuthError &&
    (preferences.error.status === 401 || ["AGE_INELIGIBLE", "FORBIDDEN"].includes(preferences.error.code)) ? preferences.error : undefined;
  const [liveStatus, setLiveStatus] = useState<{ value: PublicCourtLiveStatus | null }>();
  const [selectedRun, setSelectedRun] = useState<PublicCourtRun>();
  return <section className="cs-stack" aria-labelledby="public-court-activity">
    <h2 id="public-court-activity" tabIndex={-1}>{court.parkName}: live court activity</h2>
    <Panel>
      <Text variant="subheading">Live status and check-in</Text>
      {detail.loading ? <Text>Loading live status…</Text> : detail.data ?
        <LiveCourtStatus status={liveStatus ? liveStatus.value : detail.data.liveStatus} /> : <>
          <Feedback error="Live court details are unavailable." />
          <div><Button variant="secondary" onPress={detail.retry}>Retry live status</Button></div>
        </>}
      {!account ? <Text>Sign in as an adult player to check in, join runs, or find hitting partners.</Text> :
        !eligible ? <Text>{adultOnly}</Text> : restriction ? <Feedback error={errorMessage(restriction, adultOnly)} /> :
          detail.data && !preferences.loading && <CheckIn court={detail.data} update={(value) => setLiveStatus({ value })} />}
    </Panel>
    {eligible && detail.data && !restriction && <>
      {!preferences.loading && <Runs court={detail.data} selectedRunId={selectedRun?.id} selectRun={setSelectedRun} />}
      <Panel><Text variant="subheading">Public court matchmaking</Text>
        {preferences.loading && <Text>Loading matchmaking preferences…</Text>}
        {!!preferences.error && <><Feedback error={errorMessage(preferences.error, "Matchmaking preferences couldn’t be loaded.")} />
          <div><Button variant="secondary" onPress={preferences.retry}>Retry preferences</Button></div></>}
        {preferences.data && <Preferences courtId={court.id} initial={preferences.data} run={selectedRun}
          clearRun={() => setSelectedRun(undefined)} />}
      </Panel>
    </>}
  </section>;
}
