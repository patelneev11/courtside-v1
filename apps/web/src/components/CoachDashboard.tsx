"use client";

import { Badge, Button, Text } from "@courtside/ui/web";
import Link from "next/link";
import { api } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { useAccount } from "./AppShell";
import { collect, day, futureWindow, money, optionalProfile, Panel, ResourceNotice, time, useResource } from "./Phase2";

export function CoachDashboard() {
  const account = useAccount();
  const coachId = account?.roles.includes("coach") ? account.id : null;
  const profile = useResource(() => optionalProfile(api.coach), account?.id ?? null);
  const publicId = profile.data?.isPublic ? profile.data.userId : null;
  const schedule = useResource(async () => {
    const window = futureWindow();
    let timezone: string | undefined;
    const slots = await collect(async (cursor) => {
      const result = await api.coachAvailability(publicId!, { ...window, cursor });
      timezone = result.timezone;
      return result;
    });
    return { timezone, slots };
  }, publicId);

  return <>
    <Text variant="display">Coach Dashboard</Text>
    {!coachId && (profile.data === null || (profile.error instanceof AuthError && profile.error.code === "FORBIDDEN")) ? <Panel>
      <Text variant="heading">Coach access</Text>
      <Text>This dashboard is available to coach accounts.</Text>
      <div><Link className="cs-link" href="/profile">Back to profile</Link></div>
    </Panel> : <>
      <ResourceNotice resource={profile} loading="Loading your coach profile…" error="We couldn’t load your coach profile. Try again." />
      {profile.data === null && <Panel>
        <Text>Set up your coach profile to get started.</Text>
        <div className="cs-cta"><Link className="cs-link cs-action" href="/profile">Set up coach profile</Link></div>
      </Panel>}
      {profile.data && <div className="cs-grid">
        <Panel>
          <Text variant="heading">Availability schedule</Text>
          {publicId ? <>
            <ResourceNotice resource={schedule} loading="Loading bookable times…" error="We couldn’t load your bookable times. Try again." />
            {schedule.data?.slots.length === 0 && <Text>No published lesson times in the next 14 days.</Text>}
            <ul className="cs-list cs-stack">{schedule.data?.slots.map((slot) => <li key={slot.slotRef}>
              <Text>{day(slot.startsAt, schedule.data?.timezone)} · {time(slot.startsAt, schedule.data?.timezone)}</Text>
              <br /><Text>{slot.durationMinutes} min · {money(slot.priceCents, slot.currency)}</Text>
            </li>)}</ul>
          </> : <Text>Your profile is private. Published lesson times aren’t available for private profiles.</Text>}
          <Text>Editing your schedule isn’t available yet.</Text>
        </Panel>
        <Panel>
          <Text variant="heading">Upcoming bookings</Text>
          <Text>Student bookings aren’t available on this dashboard yet.</Text>
        </Panel>
        <Panel>
          <Text variant="heading">Stripe Connect Express</Text>
          <div><Badge>{profile.data.stripeConnectAccountId === null ? "Not started" : "Status unavailable"}</Badge></div>
          <Text>Sandbox onboarding and payout status aren’t available yet.</Text>
          <div><Button variant="secondary" disabled>Start sandbox onboarding</Button></div>
        </Panel>
      </div>}
    </>}
  </>;
}
