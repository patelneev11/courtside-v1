import { useEffect, useState } from "react";
import { View } from "react-native";
import { Alert, Badge, Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import type { Account, SignUpRole } from "../api/auth";
import { getEntitlements, type Entitlements } from "../api/profiles";
import type { RatingConfidence } from "../api/ratings";
import { authErrorMessage } from "./auth-form";
import { BlockedPlayers } from "./BlockedPlayers";
import { ProfileForm } from "./ProfileForm";
import { loadProfile, minorPrivacy, sectionError, type OwnerProfile } from "./profile-data";
import { RouteHeading } from "./RouteHeading";
import { confidenceText, RatingHistory } from "./RatingHistory";

const playerPlans = [
  ["qualis", "Qualis"], ["masters", "Masters"], ["grand_slam", "Grand Slam"],
] as const;
const coachPlans = [["starter_coach", "Starter Coach"], ["tour_pro_coach", "Tour Pro Coach"]] as const;

function Detail({ label, value, metric }: { label: string; value?: string | number | null; metric?: boolean }) {
  return <View><Text variant="label">{label}</Text><Text variant={metric ? "metric" : "body"}>{value ?? "Not set"}</Text></View>;
}

function label(value?: string | null) {
  if (!value) return null;
  return value[0].toUpperCase() + value.slice(1).replaceAll("_", "-");
}

function ProfileCard({ account, role, token, initialProfile, onSaved, onHistory }: {
  account: Account; role: SignUpRole; token: string; initialProfile?: OwnerProfile | null;
  onSaved: (profile: OwnerProfile) => void; onHistory: () => void;
}) {
  const [localProfile, setLocalProfile] = useState<OwnerProfile | null>();
  const profile = initialProfile === undefined ? localProfile : initialProfile;
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const cardName = role === "player" ? "Player card" : "Coach card";
  const player = profile && "courtsideRating" in profile ? profile : null;
  const coach = profile && "isPublic" in profile ? profile : null;

  useEffect(() => {
    if (initialProfile !== undefined) return;
    let active = true;
    loadProfile(token, role).then(
      (result) => { if (active) setLocalProfile(result); },
      () => { if (active) setLoadError(true); },
    );
    return () => { active = false; };
  }, [initialProfile, role, token, attempt]);

  return (
    <Card>
      <View style={{ gap: spacing.md }}>
        <Text variant="heading">{cardName}</Text>
        {saved && <Alert variant="success">Profile saved.</Alert>}
        {loadError ? (
          <>
            <Alert variant="error">{sectionError}</Alert>
            <Button variant="secondary" onPress={() => { setLoadError(false); setAttempt((value) => value + 1); }}>Retry profile card</Button>
          </>
        ) : profile === undefined ? <Text>Loading…</Text> : editing ? (
          <ProfileForm account={account} role={role} token={token} profile={profile}
            onCancel={() => setEditing(false)} onSaved={(result) => {
              setLocalProfile(result); onSaved(result); setEditing(false); setSaved(true);
            }} />
        ) : (
          <>
            <Detail label="Display name" value={profile?.displayName} />
            {role === "player" ? (
              <>
                <Detail label="Self-reported UTR" value={player?.selfReportedUtr} metric />
                <Detail label="Self-reported NTRP" value={player?.selfReportedNtrp} metric />
                <Detail label="Courtside rating" value={player ? Math.round(player.courtsideRating) : null} metric />
                {player && <Badge>{confidenceText(player.ratingConfidence)}</Badge>}
                <Button variant="secondary" onPress={onHistory}>View rating history</Button>
                <Detail label="Dominant hand" value={label(player?.dominantHand)} />
                <Detail label="Backhand" value={label(player?.backhandStyle)} />
                <Detail label="Preferred surface" value={label(player?.preferredSurface)} />
                <Detail label="Home ZIP" value={player?.homeZip} />
                <Detail label="Search radius" value={player?.homeRadiusMiles == null ? null : `${player.homeRadiusMiles} miles`} />
              </>
            ) : (
              <>
                <Detail label="Bio" value={coach?.bio} />
                <Detail label="Hourly rate" value={coach?.hourlyRateCents == null ? null : `$${(coach.hourlyRateCents / 100).toFixed(2)}/hr`} />
                <Detail label="Certifications" value={coach?.certifications.join(", ") || null} />
                <Detail label="Playing background" value={coach?.playingBackground} />
                <Badge>{coach?.isPublic && account.isMinor === false ? "Public" : "Private"}</Badge>
              </>
            )}
            <Detail label="Home city" value={[profile?.homeCity, profile?.homeState].filter(Boolean).join(", ") || null} />
            {account.isMinor !== false && <Alert variant="info">{minorPrivacy}</Alert>}
            <Button variant="secondary" onPress={() => { setEditing(true); setSaved(false); }}>Edit {cardName.toLowerCase()}</Button>
          </>
        )}
      </View>
    </Card>
  );
}

function Membership({ token, coachOnly }: { token: string; coachOnly: boolean }) {
  const [details, setDetails] = useState<Entitlements>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    getEntitlements(token).then(
      (result) => { if (active) setDetails(result); },
      () => { if (active) setError(true); },
    );
    return () => { active = false; };
  }, [token, attempt]);
  const membership = coachOnly ? details?.coachMembership : details?.playerMembership;
  const availablePlans = coachOnly ? coachPlans : playerPlans;
  const current = availablePlans.find(([tier]) => tier === membership?.tier)?.[1];

  return (
    <Card>
      <View style={{ gap: spacing.md }}>
        <Text variant="heading">Membership and billing</Text>
        {error ? (
          <>
            <Alert variant="error">{sectionError}</Alert>
            <Button variant="secondary" onPress={() => { setError(false); setAttempt((value) => value + 1); }}>Retry membership</Button>
          </>
        ) : !details ? <Text>Loading…</Text> : (
          <>
            {current ? <Badge variant="accent">{current}</Badge> : <Text>Not set</Text>}
            {!!membership?.billing.trialEndsAt && <Text>Trial ends {new Date(membership.billing.trialEndsAt).toLocaleDateString()}.</Text>}
          </>
        )}
      </View>
    </Card>
  );
}

export function ProfileScreen({ account, role, token, profile, onSaved, onSignedOut, active = true, safetyRevision = 0, onUnblocked = () => undefined, onRatingRead }: {
  account: Account; role?: SignUpRole; token: string; profile?: OwnerProfile | null;
  onSaved: (profile: OwnerProfile) => void; onSignedOut: () => Promise<void>;
  active?: boolean; safetyRevision?: number; onUnblocked?: () => void;
  onRatingRead?: (rating: { courtsideRating: number; ratingConfidence: RatingConfidence }) => void;
}) {
  const [history, setHistory] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string>();
  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    setError(undefined);
    try {
      await onSignedOut();
    } catch (cause) {
      setError(authErrorMessage(cause));
    } finally {
      setSigningOut(false);
    }
  }

  return (<>
    {history && active && <RatingHistory token={token} active={active} onBack={() => setHistory(false)} onRatingRead={onRatingRead} />}
    <View style={{ gap: spacing.lg, display: history ? "none" : "flex" }}>
      <RouteHeading active={active && !history}>Profile</RouteHeading>
      {role && <ProfileCard account={account} role={role} token={token} initialProfile={profile} onSaved={onSaved} onHistory={() => setHistory(true)} />}
      <Membership token={token} coachOnly={account.roles.includes("coach") && !account.roles.includes("player")} />
      <BlockedPlayers token={token} revision={safetyRevision} onUnblocked={onUnblocked} />
      <Card>
        <View style={{ gap: spacing.md }}>
          <Text variant="heading">Account</Text>
          <Text>{account.email}</Text>
          {error && <Alert variant="error">{error}</Alert>}
          <Button variant="secondary" loading={signingOut} onPress={() => { void signOut(); }}>
            {signingOut ? "Signing out" : "Sign out"}
          </Button>
        </View>
      </Card>
    </View>
  </>);
}
