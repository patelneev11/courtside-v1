"use client";

import { Badge, Button, Input, Text } from "@courtside/ui/web";
import { useState, type FormEvent, type ReactNode } from "react";
import { api, type CoachProfile, type PlayerInput, type PlayerProfile, type SkillBand } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { Confirm, Feedback, money, optionalProfile, Panel, ResourceNotice, SelectField, useResource } from "./Phase2";

const plain = (value: FormDataEntryValue | null) => typeof value === "string" && value.trim() ? value.trim() : null;
const number = (value: FormDataEntryValue | null) => plain(value) === null ? null : Number(value);
const label = (value: string | number | null | undefined) =>
  typeof value === "string" ? value.replaceAll("_", " ").replace(/^./, (initial) => initial.toUpperCase()) : value ?? "Not set";

function Definition({ term, children }: { term: string; children: ReactNode }) {
  return <div><dt>{term}</dt><dd>{children}</dd></div>;
}

function NumberField({ name, title, value, min, max, step }: {
  name: string; title: string; value?: number | null; min: number; max: number; step: number;
}) {
  return <label className="cs-field">{title}
    <input type="number" name={name} defaultValue={value ?? ""} min={min} max={max} step={step} />
  </label>;
}

function ProfileEditor<T>({ entity, heading, load, save, fields, summary }: {
  entity: string; heading: string; load: () => Promise<T>; save: (values: FormData) => Promise<T>;
  fields: (profile: T | null) => ReactNode; summary: (profile: T) => ReactNode;
}) {
  const resource = useResource(() => optionalProfile(load), entity);
  const [saved, setSaved] = useState<T>();
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const profile = saved ?? resource.data;

  function close() {
    setDiscard(false);
    setDirty(false);
    setEditing(false);
    setError("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await save(new FormData(event.currentTarget));
      setSaved(next);
      setStatus(`${heading} saved.`);
      close();
    } catch (failure) {
      const code = failure instanceof AuthError ? failure.code : "";
      if (code === "AGE_INELIGIBLE" || code === "MINOR_COACH_PUBLICATION_FORBIDDEN") setError("This account isn’t eligible to publish a coach profile.");
      else if (code === "VALIDATION_ERROR") setError("Check your entries and try again.");
      else setError("We couldn’t save these changes. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return <Panel>
    <Text variant="heading">{heading}</Text>
    <ResourceNotice resource={resource} loading={`Loading ${entity}…`} error={`We couldn’t load your ${entity}. Try again.`} />
    {profile !== undefined && (editing ? <form className="cs-stack" aria-label={`Edit ${entity}`} onSubmit={submit} onChange={() => setDirty(true)}>
      <fieldset className="cs-stack cs-fieldset" disabled={busy}>{fields(profile)}</fieldset>
      <div className="cs-row">
        <Button type="submit" loading={busy}>Save</Button>
        <Button variant="ghost" disabled={busy} onPress={() => { if (dirty) setDiscard(true); else close(); }}>Cancel</Button>
      </div>
    </form> : <>
      {profile === null ? <Text>Set up your {entity} to get started.</Text> : summary(profile)}
      <div><Button variant="secondary" onPress={() => { setStatus(""); setEditing(true); }}>{profile ? `Edit ${entity}` : `Set up ${entity}`}</Button></div>
    </>)}
    <Feedback loading={busy ? "Saving…" : undefined} status={status} error={error} />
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
  }} fields={(profile) => <>
    <div className="cs-grid">
      <Input label="Display name" name="displayName" defaultValue={profile?.displayName ?? ""} />
      <NumberField title="UTR (self-reported)" name="utr" value={profile?.selfReportedUtr} min={1} max={16.5} step={.01} />
      <NumberField title="NTRP (self-reported)" name="ntrp" value={profile?.selfReportedNtrp} min={1} max={7} step={.1} />
      <SelectField label="Dominant hand" name="dominantHand" defaultValue={profile?.dominantHand ?? ""} options={option(["right", "left", "ambidextrous"])} />
      <SelectField label="Backhand" name="backhandStyle" defaultValue={profile?.backhandStyle ?? ""} options={option(["one_handed", "two_handed"])} />
      <SelectField label="Preferred surface" name="preferredSurface" defaultValue={profile?.preferredSurface ?? ""} options={option(["hard", "clay", "grass", "indoor", "any"])} />
      <Input label="Home city" name="city" defaultValue={profile?.homeCity ?? ""} />
      <Input label="State" name="state" defaultValue={profile?.homeState ?? ""} />
      <Input label="ZIP code" name="zip" defaultValue={profile?.homeZip ?? ""} />
      <NumberField title="Home radius (miles)" name="radius" value={profile ? profile.homeRadiusMiles : 15} min={1} max={100} step={1} />
      {profile === null && <SelectField label="Starting skill band (optional)" name="provisionalSkillBand" options={option(["3.0", "3.5", "4.0", "4.5"])} />}
    </div>
  </>} summary={(profile) => <dl className="cs-grid">
    <Definition term="Display name">{label(profile.displayName)}</Definition>
    <Definition term="UTR (self-reported)">{label(profile.selfReportedUtr)}</Definition>
    <Definition term="NTRP (self-reported)">{label(profile.selfReportedNtrp)}</Definition>
    <Definition term="Courtside rating">{profile.courtsideRating} <Badge>{label(profile.ratingConfidence)}</Badge></Definition>
    <Definition term="Dominant hand">{label(profile.dominantHand)}</Definition>
    <Definition term="Backhand">{label(profile.backhandStyle)}</Definition>
    <Definition term="Preferred surface">{label(profile.preferredSurface)}</Definition>
    <Definition term="Home city">{[profile.homeCity, profile.homeState, profile.homeZip].filter(Boolean).join(", ") || "Not set"}</Definition>
    <Definition term="Home radius">{profile.homeRadiusMiles ? `${profile.homeRadiusMiles} mi` : "Not set"}</Definition>
  </dl>} />;
}

export function CoachCard({ isMinor }: { isMinor: boolean }) {
  return <ProfileEditor<CoachProfile> entity="coach profile" heading="Coach profile" load={api.coach} save={(data) => {
    const hourly = number(data.get("rate"));
    return api.saveCoach({
      displayName: plain(data.get("displayName")), bio: plain(data.get("bio")), playingBackground: plain(data.get("background")),
      certifications: (plain(data.get("certifications")) ?? "").split(",").map((item) => item.trim()).filter(Boolean),
      hourlyRateCents: hourly === null ? null : Math.round(hourly * 100), homeCity: plain(data.get("city")),
      homeState: plain(data.get("state")), isPublic: !isMinor && data.has("public"),
    });
  }} fields={(profile) => <>
    <div className="cs-grid">
      <Input label="Display name" name="displayName" defaultValue={profile?.displayName ?? ""} />
      <Input label="Home city" name="city" defaultValue={profile?.homeCity ?? ""} />
      <Input label="State" name="state" defaultValue={profile?.homeState ?? ""} />
      <NumberField title="Hourly rate (USD)" name="rate" value={profile?.hourlyRateCents == null ? null : profile.hourlyRateCents / 100}
        min={0} max={21474836.47} step={.01} />
    </div>
    <Input label="Certifications" name="certifications" helperText="Separate certifications with commas." defaultValue={profile?.certifications.join(", ") ?? ""} />
    <label className="cs-field">Playing background<textarea name="background" rows={3} defaultValue={profile?.playingBackground ?? ""} /></label>
    <label className="cs-field">Bio<textarea name="bio" rows={4} defaultValue={profile?.bio ?? ""} /></label>
    {isMinor ? <Text>Only eligible adults can publish a coach profile.</Text> : <label className="cs-row cs-check">
      <input type="checkbox" name="public" defaultChecked={profile?.isPublic} /> Show in the coach directory
    </label>}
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
