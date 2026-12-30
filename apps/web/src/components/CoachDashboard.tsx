"use client";

import { Badge, Button, Text } from "@courtside/ui/web";
import Link from "next/link";
import { api } from "@/lib/api";
import { useAccount } from "./AppShell";
import { collect, day, futureWindow, money, optionalProfile, Panel, ResourceNotice, time, useResource } from "./Phase2";
import { ProductHeader } from "./ProductHeader";

export function CoachDashboard() {
  const account = useAccount();
  const coachId = account?.roles.includes("coach") ? account.id : null;
  const profile = useResource(() => optionalProfile(api.coach), coachId);
  const classes = useResource(async () => (await collect((cursor) => api.classes({ cursor })))
    .filter((session) => session.coachUserId === coachId)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt)), coachId);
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
    {!coachId ? <>
      <ProductHeader title="Coach access" kicker="Classes, availability and profile" />
      <Panel>
      <Text>This dashboard is available to coach accounts.</Text>
      <div><Link className="cs-link" href="/profile">Back to profile</Link></div>
      </Panel>
    </> : <>
      <ProductHeader title="Coach Dashboard" kicker="Classes, availability and profile" />
      <ResourceNotice resource={profile} loading="Loading your coach profile…" error="We couldn’t load your coach profile. Try again." />
      {profile.data === null && <Panel>
        <Text>Set up your coach profile to get started.</Text>
        <div className="cs-cta"><Link className="cs-link cs-action" href="/profile">Set up coach profile</Link></div>
      </Panel>}
      <div className="cs-grid">
        <Panel>
          <Text variant="heading">Public classes</Text>
          <ResourceNotice resource={classes} loading="Loading your public classes…" error="We couldn’t load your public classes. Try again." />
          {classes.data?.length === 0 && <Text>No upcoming public classes.</Text>}
          {classes.data && classes.data.length > 0 && <ul className="cs-list cs-stack">{classes.data.map((session) => <li key={session.id}>
            <Text variant="subheading">{session.name}</Text>
            <Text>{day(session.startsAt, session.timezone)} · {time(session.startsAt, session.timezone)}</Text>
            <br /><Text>{money(session.priceCents, session.currency)}</Text>
          </li>)}</ul>}
          <Text>Class editing and rosters aren’t available here yet.</Text>
        </Panel>
        {profile.data && <>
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
            <Text variant="heading">Earnings</Text>
            <Text>Earnings and payouts aren’t available here yet.</Text>
          </Panel>
          <Panel>
            <Text variant="heading">Stripe Connect Express</Text>
            <div><Badge>{profile.data.stripeConnectAccountId === null ? "Not started" : "Status unavailable"}</Badge></div>
            <Text>Sandbox onboarding and payout status aren’t available yet.</Text>
            <div><Button variant="secondary" disabled>Start sandbox onboarding</Button></div>
          </Panel>
        </>}
      </div>
    </>}
  </>;
}
