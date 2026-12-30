"use client";

import { Badge, Button, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import { useAccount } from "./AppShell";
import { day, Feedback, Panel, planName, ResourceNotice, useResource } from "./Phase2";
import { CoachCard, PlayerCard } from "./ProfileCards";
import { ProductHeader } from "./ProductHeader";

const billingNames = { stripe_billing: "Stripe", apple_app_store: "Apple App Store", google_play: "Google Play" };

function Membership() {
  const memberships = useResource(api.entitlements, "memberships");
  const [now] = useState(Date.now);
  const player = memberships.data?.playerMembership;
  return <section id="membership" aria-label="Membership and billing"><Panel>
    <Text variant="heading">Membership and billing</Text>
    <ResourceNotice resource={memberships} loading="Loading membership…" error="We couldn’t load your membership. Try again." />
    {memberships.data && <>
      {[player, memberships.data.coachMembership].map((membership, index) => membership && <div className="cs-row" key={membership.tier}>
        <Text>{index === 0 ? "Player plan" : "Coach plan"}</Text>
        <Badge>{planName(membership.tier)}</Badge>
        <Text>Billing source: {membership.billing.provider ? billingNames[membership.billing.provider] : "None"}</Text>
      </div>)}
      {!player && !memberships.data.coachMembership && <Text>No current plan.</Text>}
      <Text>{player?.billing.trialEndsAt && new Date(player.billing.trialEndsAt).getTime() > now ?
        `Trial ends ${day(player.billing.trialEndsAt)}.` : "No active player trial."}</Text>
      <Text variant="subheading">Granted access</Text>
      {memberships.data.grantedEntitlements?.length ? <ul>
        {memberships.data.grantedEntitlements.map((entitlement) => <li key={entitlement}>{entitlement}</li>)}
      </ul> : <Text>No additional access is listed for your account.</Text>}
    </>}
  </Panel></section>;
}

export function Profile() {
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
    <ProductHeader title="Profile" kicker="Player card, gear and settings" />
    <div className="cs-profile-layout">
      {account.roles.includes("player") && <div className="cs-profile-player"><PlayerCard /></div>}
      <div className="cs-stack">
      {account.roles.includes("coach") && <CoachCard isMinor={account.isMinor} />}
      <Membership />
      <Panel>
        <Text variant="heading">Account</Text>
        <Text>{account.email}</Text>
        <div className="cs-cta">
          <Link className="cs-link" href="/settings/account">Account settings</Link>
          <Button variant="secondary" loading={busy} onPress={signOut}>Sign out</Button>
        </div>
        <Feedback loading={busy ? "Signing out…" : undefined} error={error} />
      </Panel>
      </div>
    </div>
  </>;
}
