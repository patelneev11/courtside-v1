"use client";

import { Badge, Button, Input, Text } from "@courtside/ui/web";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, type CoachProfile, type PlayerInput, type PlayerProfile, type SkillBand } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { collect, Confirm, day, Feedback, money, optionalProfile, Panel, ResourceNotice, SelectField, useResource } from "./Phase2";
import { PlayNotice } from "./PlayShared";

const plain = (value: FormDataEntryValue | null) => typeof value === "string" && value.trim() ? value.trim() : null;
const number = (value: FormDataEntryValue | null) => plain(value) === null ? null : Number(value);
const label = (value: string | number | null | undefined) =>
  typeof value === "string" ? value.replaceAll("_", " ").replace(/^./, (initial) => initial.toUpperCase()) : value ?? "Not set";

function Definition({ term, children }: { term: string; children: ReactNode }) {
  return <div><dt>{term}</dt><dd>{children}</dd></div>;
}

function NumberField({ name, title, value, min, max, step, error }: {
  name: string; title: string; value?: number | null; min: number; max: number; step: number; error?: string;
}) {
  const id = useId();
  return <div className="cs-field">
    <label htmlFor={id}>{title}</label>
    <input id={id} type="number" name={name} defaultValue={value ?? ""} min={min} max={max} step={step}
      aria-invalid={!!error || undefined} aria-describedby={error ? `${id}-error` : undefined} />
    {error && <span id={`${id}-error`} className="cs-field-error">{error}</span>}
  </div>;
}

function ProfileTextArea({ title, name, rows, value, error }: {
  title: string; name: string; rows: number; value?: string | null; error?: string;
}) {
  const id = useId();
  return <div className="cs-field">
    <label htmlFor={id}>{title}</label>
    <textarea id={id} name={name} rows={rows} defaultValue={value ?? ""}
      aria-invalid={!!error || undefined} aria-describedby={error ? `${id}-error` : undefined} />
    {error && <span id={`${id}-error`} className="cs-field-error">{error}</span>}
  </div>;
}

function fieldErrors(details: unknown): Record<string, string> {
  if (!details || typeof details !== "object" || !("fieldErrors" in details) ||
    !details.fieldErrors || typeof details.fieldErrors !== "object") return {};
  return Object.fromEntries(Object.entries(details.fieldErrors).flatMap(([field, value]) =>
    (typeof value === "string" && value.trim()) || (Array.isArray(value) && value.some((item) => typeof item === "string" && item.trim()))
      ? [[field, "Check this value and try again."]] : []));
}

function ProfileEditor<T>({ entity, heading, load, save, fields, summary }: {
  entity: string; heading: string; load: () => Promise<T>; save: (values: FormData) => Promise<T>;
  fields: (profile: T | null, errors: Record<string, string>) => ReactNode; summary: (profile: T) => ReactNode;
}) {
  const resource = useResource(() => optionalProfile(load), entity);
  const [saved, setSaved] = useState<T>();
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [status, setStatus] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const profile = saved ?? resource.data;

  useEffect(() => {
    if (!error || busy) return;
    (form.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? alert.current)?.focus();
  }, [busy, error, errors]);

  function close() {
    setDiscard(false);
    setDirty(false);
    setEditing(false);
    setError("");
    setErrors({});
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setErrors({});
    try {
      const next = await save(new FormData(event.currentTarget));
      setSaved(next);
      setStatus(`${heading} saved.`);
      close();
    } catch (failure) {
      const code = failure instanceof AuthError ? failure.code : "";
      if (code === "AGE_INELIGIBLE" || code === "MINOR_COACH_PUBLICATION_FORBIDDEN") setError("This account isn’t eligible to publish a coach profile.");
      else if (failure instanceof AuthError && code === "VALIDATION_ERROR") {
        setErrors(fieldErrors(failure.details));
        setError("Check your entries and try again.");
      }
      else setError("We couldn’t save these changes. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return <Panel>
    <Text variant="heading">{heading}</Text>
    <ResourceNotice resource={resource} loading={`Loading ${entity}…`} error={`We couldn’t load your ${entity}. Try again.`} />
    {profile !== undefined && (editing ? <form ref={form} className="cs-stack" aria-label={`Edit ${entity}`} onSubmit={submit} onChange={() => setDirty(true)}>
      <fieldset className="cs-stack cs-fieldset" disabled={busy}>{fields(profile, errors)}</fieldset>
      <div className="cs-row cs-cta">
        <Button type="submit" loading={busy}>Save</Button>
        <Button variant="ghost" disabled={busy} onPress={() => { if (dirty) setDiscard(true); else close(); }}>Cancel</Button>
      </div>
    </form> : <>
      {profile === null ? <Text>Set up your {entity} to get started.</Text> : summary(profile)}
      <div className="cs-cta"><Button variant="secondary" onPress={() => { setStatus(""); setEditing(true); }}>{profile ? `Edit ${entity}` : `Set up ${entity}`}</Button></div>
    </>)}
    <Feedback loading={busy ? "Saving…" : undefined} status={status} />
    {error && <div ref={alert} role="alert" tabIndex={-1} className="cs-field-error">{error}</div>}
    {discard && <Confirm title="Discard changes?" confirm="Discard changes" onConfirm={close} onClose={() => setDiscard(false)}>
      <Text>Your edits haven’t been saved.</Text>
    </Confirm>}
  </Panel>;
}

const option = (values: string[]) => [["", "Not set"] as const, ...values.map((value) => [value, String(label(value))] as const)];

export function PlayerCard() {
  return <ProfileEditor<PlayerProfile> entity="player card" heading="Player card" load={api.player} save={(data) => {
    const band = plain(data.get("provisionalSkillBand")) as SkillBand | null;
    return api.savePlayer({
      displayName: plain(data.get("displayName")), selfReportedUtr: number(data.get("utr")), selfReportedNtrp: number(data.get("ntrp")),
      dominantHand: plain(data.get("dominantHand")) as PlayerInput["dominantHand"],
      backhandStyle: plain(data.get("backhandStyle")) as PlayerInput["backhandStyle"],
      preferredSurface: plain(data.get("preferredSurface")) as PlayerInput["preferredSurface"],
      homeCity: plain(data.get("city")), homeState: plain(data.get("state")), homeZip: plain(data.get("zip")), homeRadiusMiles: number(data.get("radius")),
      ...(band ? { provisionalSkillBand: band } : {}),
    });
  }} fields={(profile, errors) => <>
    <div className="cs-grid">
      <Input label="Display name" name="displayName" defaultValue={profile?.displayName ?? ""} error={errors.displayName} />
      <NumberField title="UTR (self-reported)" name="utr" value={profile?.selfReportedUtr} min={1} max={16.5} step={.01} error={errors.selfReportedUtr} />
      <NumberField title="NTRP (self-reported)" name="ntrp" value={profile?.selfReportedNtrp} min={1} max={7} step={.1} error={errors.selfReportedNtrp} />
      <SelectField label="Dominant hand" name="dominantHand" defaultValue={profile?.dominantHand ?? ""} options={option(["right", "left", "ambidextrous"])} error={errors.dominantHand} />
      <SelectField label="Backhand" name="backhandStyle" defaultValue={profile?.backhandStyle ?? ""} options={option(["one_handed", "two_handed"])} error={errors.backhandStyle} />
      <SelectField label="Preferred surface" name="preferredSurface" defaultValue={profile?.preferredSurface ?? ""} options={option(["hard", "clay", "grass", "indoor", "any"])} error={errors.preferredSurface} />
      <Input label="Home city" name="city" defaultValue={profile?.homeCity ?? ""} error={errors.homeCity} />
      <Input label="State" name="state" defaultValue={profile?.homeState ?? ""} error={errors.homeState} />
      <Input label="ZIP code" name="zip" defaultValue={profile?.homeZip ?? ""} error={errors.homeZip} />
      <NumberField title="Home radius (miles)" name="radius" value={profile ? profile.homeRadiusMiles : 15} min={1} max={100} step={1} error={errors.homeRadiusMiles} />
      {profile === null && <SelectField label="Starting skill band (optional)" name="provisionalSkillBand" options={option(["3.0", "3.5", "4.0", "4.5"])} error={errors.provisionalSkillBand} />}
    </div>
  </>} summary={(profile) => <dl className="cs-grid cs-player-card-details">
    <Definition term="Display name">{label(profile.displayName)}</Definition>
    <Definition term="UTR (self-reported)"><span className="cs-metric" data-metric-pop="">{label(profile.selfReportedUtr)}</span></Definition>
    <Definition term="NTRP (self-reported)"><span className="cs-metric">{label(profile.selfReportedNtrp)}</span></Definition>
    <Definition term="Courtside rating"><CourtsideRating profile={profile} /></Definition>
    <Definition term="Dominant hand">{label(profile.dominantHand)}</Definition>
    <Definition term="Backhand">{label(profile.backhandStyle)}</Definition>
    <Definition term="Preferred surface">{label(profile.preferredSurface)}</Definition>
    <Definition term="Home city">{[profile.homeCity, profile.homeState, profile.homeZip].filter(Boolean).join(", ") || "Not set"}</Definition>
    <Definition term="Home radius">{profile.homeRadiusMiles ? `${profile.homeRadiusMiles} mi` : "Not set"}</Definition>
  </dl>} />;
}

function CourtsideRating({ profile }: { profile: PlayerProfile }) {
  const [open, setOpen] = useState(false);
  const history = useResource(() => collect((cursor) => api.ratingHistory({ cursor })), open ? profile.userId : null);
  return <div className="cs-stack">
    <div className="cs-row"><span className="cs-metric-pop"><Text variant="metric">{Math.round(profile.courtsideRating)}</Text></span>
      <Badge>{label(profile.ratingConfidence)}</Badge></div>
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cs-play-disclosure">{open ? "Hide rating history" : "View rating history"}</summary>
      {open && <div className="cs-stack">
        <PlayNotice resource={history} loading="Loading rating history…" error="We couldn’t load your rating history." />
        {history.data?.length === 0 && <Text>No rated matches yet.</Text>}
        {!!history.data?.length && <ul className="cs-stack cs-list" aria-label="Rating history">
          {history.data.map((entry) => {
            const delta = Math.round(entry.ratingAfter - entry.ratingBefore);
            return <li key={entry.matchId} className="cs-stack">
              <Text>{day(entry.appliedAt)}</Text>
              <div className="cs-row">
                <Text>Rating</Text><Text variant="metric">{Math.round(entry.ratingAfter)}</Text>
                <Text>Change</Text><Text variant="metric">{delta > 0 ? "+" : ""}{delta}</Text>
                <Badge>{label(entry.confidence)}</Badge>
              </div>
            </li>;
          })}
        </ul>}
      </div>}
    </details>
  </div>;
}

export function CoachCard({ isMinor }: { isMinor: boolean }) {
  const publicationErrorId = useId();
  return <ProfileEditor<CoachProfile> entity="coach profile" heading="Coach profile" load={api.coach} save={(data) => {
    const hourly = number(data.get("rate"));
    return api.saveCoach({
      displayName: plain(data.get("displayName")), bio: plain(data.get("bio")), playingBackground: plain(data.get("background")),
      certifications: (plain(data.get("certifications")) ?? "").split(",").map((item) => item.trim()).filter(Boolean),
      hourlyRateCents: hourly === null ? null : Math.round(hourly * 100), homeCity: plain(data.get("city")),
      homeState: plain(data.get("state")), isPublic: !isMinor && data.has("public"),
    });
  }} fields={(profile, errors) => <>
    <div className="cs-grid">
      <Input label="Display name" name="displayName" defaultValue={profile?.displayName ?? ""} error={errors.displayName} />
      <Input label="Home city" name="city" defaultValue={profile?.homeCity ?? ""} error={errors.homeCity} />
      <Input label="State" name="state" defaultValue={profile?.homeState ?? ""} error={errors.homeState} />
      <NumberField title="Hourly rate (USD)" name="rate" value={profile?.hourlyRateCents == null ? null : profile.hourlyRateCents / 100}
        min={0} max={21474836.47} step={.01} error={errors.hourlyRateCents} />
    </div>
    <Input label="Certifications" name="certifications" helperText="Separate certifications with commas." defaultValue={profile?.certifications.join(", ") ?? ""} error={errors.certifications} />
    <ProfileTextArea title="Playing background" name="background" rows={3} value={profile?.playingBackground} error={errors.playingBackground} />
    <ProfileTextArea title="Bio" name="bio" rows={4} value={profile?.bio} error={errors.bio} />
    {isMinor ? <Text>Only eligible adults can publish a coach profile.</Text> : <div>
      <label className="cs-row cs-check"><input type="checkbox" name="public" defaultChecked={profile?.isPublic}
        aria-invalid={!!errors.isPublic || undefined} aria-describedby={errors.isPublic ? publicationErrorId : undefined} /> Show in the coach directory</label>
      {errors.isPublic && <span id={publicationErrorId} className="cs-field-error">{errors.isPublic}</span>}
    </div>}
  </>} summary={(profile) => <dl className="cs-grid">
    <Definition term="Display name">{profile.displayName || "Not set"}</Definition>
    <Definition term="Bio">{profile.bio || "Not set"}</Definition>
    <Definition term="Playing background">{profile.playingBackground || "Not set"}</Definition>
    <Definition term="Certifications">{profile.certifications.join(", ") || "Not set"}</Definition>
    <Definition term="Hourly rate">{profile.hourlyRateCents === null ? "Not set" : money(profile.hourlyRateCents)}</Definition>
    <Definition term="Home city">{[profile.homeCity, profile.homeState].filter(Boolean).join(", ") || "Not set"}</Definition>
    <Definition term="Visibility"><Badge>{profile.isPublic ? "Published" : "Private"}</Badge></Definition>
  </dl>} />;
}
