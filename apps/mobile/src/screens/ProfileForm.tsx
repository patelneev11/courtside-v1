import { useState } from "react";
import { Pressable, View } from "react-native";
import { Alert, Button, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, radii, spacing } from "@courtside/ui/tokens";
import type { Account, SignUpRole } from "../api/auth";
import { upsertCoachProfile, upsertPlayerProfile, type ProvisionalSkillBand } from "../api/profiles";
import { AuthInput } from "./AuthInput";
import { minorPrivacy, type OwnerProfile } from "./profile-data";

type Option<T extends string> = readonly [T, string];
const hands = [["right", "Right"], ["left", "Left"], ["ambidextrous", "Ambidextrous"]] as const;
const backhands = [["one_handed", "One-handed"], ["two_handed", "Two-handed"]] as const;
const surfaces = [["hard", "Hard"], ["clay", "Clay"], ["grass", "Grass"], ["indoor", "Indoor"], ["any", "Any"]] as const;
const bands = [["3.0", "3.0"], ["3.5", "3.5"], ["4.0", "4.0"], ["4.5", "4.5"]] as const;

export function Choices<T extends string>({ label, choices, value, onChange, disabled }: {
  label: string;
  choices: readonly Option<T>[];
  value: T | null;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: spacing.xs }}>
      <Text variant="label">{label}</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.xs }}>
        {choices.map(([option, title]) => (
          <Pressable key={option} accessibilityRole="radio" accessibilityLabel={title} aria-checked={value === option}
            accessibilityState={{ checked: value === option, disabled }} disabled={disabled} onPress={() => onChange(option)}
            style={{
              minWidth: minTouchTarget, minHeight: minTouchTarget, justifyContent: "center", paddingHorizontal: spacing.sm,
              borderRadius: radii.control, borderWidth: value === option ? 2 : 1, borderColor: value === option ? theme.primary : theme.border,
            }}>
            <Text>{value === option ? `◉ ${title}` : title}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const optional = (value: string) => value.trim() || null;
const numberText = (value?: number | null) => value == null ? "" : String(value);

export function ProfileForm({ account, role, token, profile, setup = false, onSaved, onCancel, onSavingChange }: {
  account: Account;
  role: SignUpRole;
  token: string;
  profile?: OwnerProfile | null;
  setup?: boolean;
  onSaved: (profile: OwnerProfile) => void;
  onCancel?: () => void;
  onSavingChange?: (saving: boolean) => void;
}) {
  const player = profile && "courtsideRating" in profile ? profile : null;
  const coach = profile && "isPublic" in profile ? profile : null;
  const [initial] = useState(() => ({
    name: profile ? profile.displayName ?? "" : account.name ?? "",
    city: profile?.homeCity ?? "", state: profile?.homeState ?? "", zip: player?.homeZip ?? "",
    radius: player ? numberText(player.homeRadiusMiles) : "15",
    utr: numberText(player?.selfReportedUtr), ntrp: numberText(player?.selfReportedNtrp),
    hand: player?.dominantHand ?? null, backhand: player?.backhandStyle ?? null, surface: player?.preferredSurface ?? null,
    band: null as ProvisionalSkillBand | null, bio: coach?.bio ?? "",
    rate: numberText(coach?.hourlyRateCents == null ? null : coach.hourlyRateCents / 100),
    certifications: coach?.certifications.join(", ") ?? "", background: coach?.playingBackground ?? "",
  }));
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState<Partial<Record<keyof typeof initial, string>>>({});
  const [saveError, setSaveError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [discard, setDiscard] = useState(false);
  const playerRole = role === "player";
  const seedSkillBand = playerRole && (setup || profile === null);
  const dirty = Object.keys(form).some((key) => form[key as keyof typeof form] !== initial[key as keyof typeof initial]);

  function set<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  }

  async function save() {
    if (saving) return;
    const next: typeof errors = {};
    if (!optional(form.name)) next.name = "Enter a display name.";
    if (playerRole) {
      if (form.zip && !/^\d{5}$/.test(form.zip.trim())) next.zip = "Enter a 5-digit ZIP code.";
      if (form.radius && (!/^\d+$/.test(form.radius.trim()) || +form.radius < 1 || +form.radius > 100)) {
        next.radius = "Enter a radius from 1 to 100 miles.";
      }
      if (form.utr && (!/^\d+(\.\d{1,2})?$/.test(form.utr.trim()) || +form.utr < 1 || +form.utr > 16.5)) {
        next.utr = "Enter a UTR from 1.0 to 16.5.";
      }
      if (form.ntrp && (!/^\d+(\.\d)?$/.test(form.ntrp.trim()) || +form.ntrp < 1 || +form.ntrp > 7)) {
        next.ntrp = "Enter an NTRP from 1.0 to 7.0.";
      }
    } else if (form.rate && (!/^\d+(\.\d{1,2})?$/.test(form.rate.trim()) || Math.round(+form.rate * 100) > 2147483647)) {
      next.rate = "Enter a valid hourly rate.";
    }
    setErrors(next);
    setSaveError(false);
    if (Object.keys(next).length) return;
    const identity = { displayName: optional(form.name), homeCity: optional(form.city), homeState: optional(form.state) };
    setSaving(true);
    onSavingChange?.(true);
    try {
      const saved = playerRole ? await upsertPlayerProfile(token, {
        ...identity, homeZip: optional(form.zip), homeRadiusMiles: optional(form.radius) ? +form.radius : null,
        selfReportedUtr: optional(form.utr) ? +form.utr : null, selfReportedNtrp: optional(form.ntrp) ? +form.ntrp : null,
        dominantHand: form.hand, backhandStyle: form.backhand, preferredSurface: form.surface,
        ...(seedSkillBand && form.band ? { provisionalSkillBand: form.band } : {}),
      }) : await upsertCoachProfile(token, {
        ...identity, bio: optional(form.bio), hourlyRateCents: optional(form.rate) ? Math.round(+form.rate * 100) : null,
        certifications: coach && form.certifications === initial.certifications ? coach.certifications
          : form.certifications.split(",").map((value) => value.trim()).filter(Boolean),
        playingBackground: optional(form.background), isPublic: account.isMinor === false && (coach?.isPublic ?? false),
      });
      onSaved(saved);
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
      onSavingChange?.(false);
    }
  }

  function field(key: "name" | "city" | "state" | "zip" | "radius" | "utr" | "ntrp" | "bio" | "rate" | "certifications" | "background",
    label: string, type?: "number" | "decimal") {
    return <AuthInput label={label} required={key === "name"} value={form[key]} onChangeText={(value) => set(key, value)}
      error={errors[key]} type={type} disabled={saving || discard} />;
  }

  return (
    <View style={{ gap: spacing.md }}>
      {account.isMinor !== false && <Alert variant="info">{minorPrivacy}</Alert>}
      {field("name", "Display name")}
      {field("city", "Home city")}
      {field("state", "Home state")}
      {playerRole ? (
        <>
          {field("zip", "Home ZIP", "number")}
          {field("radius", "Search radius (miles)", "number")}
          <Choices label="Dominant hand" choices={hands} value={form.hand} onChange={(value) => set("hand", value)} disabled={saving || discard} />
          <Choices label="Backhand" choices={backhands} value={form.backhand} onChange={(value) => set("backhand", value)} disabled={saving || discard} />
          <Choices label="Preferred surface" choices={surfaces} value={form.surface} onChange={(value) => set("surface", value)} disabled={saving || discard} />
          {field("utr", "Self-reported UTR", "decimal")}
          {field("ntrp", "Self-reported NTRP", "decimal")}
          {seedSkillBand && <>
            <Choices label="Your skill band" choices={bands} value={form.band} onChange={(value) => set("band", value)} disabled={saving || discard} />
            <Text variant="caption">A starting point only. Your Courtside rating stays provisional until five rated matches.</Text>
          </>}
        </>
      ) : (
        <>
          {field("bio", "Bio")}
          {field("rate", "Hourly rate (USD)", "decimal")}
          {field("certifications", "Certifications (comma separated)")}
          {field("background", "Playing background")}
        </>
      )}
      {saveError && <Alert variant="error">We couldn't save. Try again.</Alert>}
      {discard ? (
        <View style={{ gap: spacing.sm }}>
          <Alert variant="info">Discard changes?</Alert>
          <Button variant="secondary" onPress={onCancel}>Discard changes</Button>
          <Button variant="ghost" onPress={() => setDiscard(false)}>Keep editing</Button>
        </View>
      ) : (
        <>
          <Button loading={saving} onPress={() => { void save(); }}>{saving ? "Saving" : setup ? "Continue to app" : "Save"}</Button>
          {onCancel && <Button variant="ghost" disabled={saving} onPress={() => dirty ? setDiscard(true) : onCancel()}>Cancel</Button>}
        </>
      )}
    </View>
  );
}
