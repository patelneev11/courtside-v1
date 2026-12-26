"use client";

import { Badge, Button, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import { useAccount } from "./AppShell";
import { day, Feedback, Panel, planName, ResourceNotice, useResource } from "./Phase2";
import { CoachCard, PlayerCard } from "./ProfileCards";
import { TennisBag } from "./TennisBag";

function Membership({ plans }: { plans: boolean }) {
  const memberships = useResource(api.entitlements, "memberships");
  const [now] = useState(Date.now);
  const player = memberships.data?.playerMembership;
  return <Panel>
    <Text variant="heading">{plans ? "Plans" : "Membership and billing"}</Text>
    <ResourceNotice resource={memberships} loading="Loading membership…" error="We couldn’t load your membership. Try again." />
    {memberships.data && <>
      <div className="cs-row">
        {[player, memberships.data.coachMembership].flatMap((membership) => membership ? [<Badge key={membership.tier}>{planName(membership.tier)}</Badge>] : [])}
      </div>
      <Text>{player?.billing.trialEndsAt && new Date(player.billing.trialEndsAt).getTime() > now ?
        `Trial ends ${day(player.billing.trialEndsAt)}.` : "No active player trial."}</Text>
      {plans ? <>
        <div className="cs-grid">
          {(["qualis", "masters", "grand_slam"] as const).map((tier) => <Panel key={tier}>
            <Text variant="subheading">{planName(tier)}</Text>
            <Text>{tier === "qualis" ? "Search and book courts, lessons, and classes." : tier === "masters" ? "Reduced Courtside booking fees." : "Priority access with no Courtside booking fee."}</Text>
            {tier === player?.tier && <div><Badge>Current plan</Badge></div>}
          </Panel>)}
        </div>
        <Text>Plan prices and changes aren’t available here yet.</Text>
        <div><Link className="cs-link" href="/profile">Back to profile</Link></div>
      </> : <>
        <Text variant="subheading">Saved cards</Text>
        <Text>Saved cards aren’t available to manage here yet.</Text>
        <div><Link className="cs-link cs-action" href="/profile?view=plans">See plans</Link></div>
      </>}
    </>}
  </Panel>;
}

export function Profile({ plans }: { plans: boolean }) {
  const account = useAccount();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!account) return null;

  async function signOut() {
    setBusy(true);
    setError("");
    try {
      await api.logout();
      router.replace("/sign-in");
    } catch {
      setError("We couldn’t sign you out. Try again.");
      setBusy(false);
    }
  }

  return <>
    <Text variant="display">Profile</Text>
    {plans ? <Membership plans /> : <>
      {account.roles.includes("player") && <PlayerCard />}
      {account.roles.includes("coach") && <CoachCard isMinor={account.isMinor} />}
      {account.roles.includes("player") && <TennisBag key={account.id} userId={account.id} />}
      <Membership plans={false} />
      <Panel>
        <Text variant="heading">Account</Text>
        <Text>{account.email}</Text>
        <div><Button variant="secondary" loading={busy} onPress={signOut}>Sign out</Button></div>
        <Feedback loading={busy ? "Signing out…" : undefined} error={error} />
      </Panel>
    </>}
  </>;
}
