"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { focusHeading } from "@/lib/focus";
import { AppShell, useAccount } from "./AppShell";
import { collect, optionalProfile, useResource } from "./Phase2";
import { ProductHeader } from "./ProductHeader";
import { opponentName } from "./PlayMatches";

export function SignedInHome() {
  return <AppShell><HomeDashboard /></AppShell>;
}

function HomeDashboard() {
  const account = useAccount();
  const key = account?.id ?? null;
  const playerKey = account?.roles.includes("player") ? key : null;
  const [now] = useState(() => new Date());
  const profile = useResource(() => optionalProfile(api.player), playerKey);
  const matches = useResource(() => collect((cursor) => api.matches({ cursor, limit: 100 })), playerKey);
  const bookings = useResource(() => collect((cursor) => api.bookings({ cursor, limit: 100 })), key);
  const sessions = useResource(() => api.sessions({ limit: 20 }), playerKey);
  const feed = useResource(() => api.feed({ limit: 3 }), playerKey);
  useEffect(() => {
    if (document.activeElement === document.body) focusHeading();
  }, []);
  const match = matches.data?.filter((item) => item.source === "league" && item.status === "scheduled" &&
    item.scheduledStartsAt && Date.parse(item.scheduledStartsAt) >= now.getTime())
    .sort((a, b) => Date.parse(a.scheduledStartsAt!) - Date.parse(b.scheduledStartsAt!))[0];
  const booking = bookings.data?.filter((item) => item.status === "confirmed" && Date.parse(item.startsAt) >= now.getTime())
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))[0];
  const greeting = now.getHours() < 12 ? "Good morning" : now.getHours() < 18 ? "Good afternoon" : "Good evening";
  const name = account?.name?.trim().split(/\s+/)[0];

  return <>
    <ProductHeader title={name ? `${greeting}, ${name}` : "Home"}
      kicker={new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" }).format(now)}
      onSessionLogged={sessions.retry} />
    <div className="cs-home-lead">
      {playerKey && <article className="cs-dashboard-card cs-dashboard-feature">
        <p className="cs-product-kicker">Next league match</p>
        <h2>{match ? `You vs. ${opponentName(match, playerKey)}` : "Your next match"}</h2>
        <p>{matches.loading ? "Loading matches…" : matches.error ? "Matches are unavailable right now." :
          match ? <DashboardTime value={match.scheduledStartsAt!} /> : "No upcoming league matches."}</p>
        <Link className="cs-product-button" href="/challenge?tab=leagues">View matches</Link>
      </article>}
      <article className="cs-dashboard-card">
        <p className="cs-product-kicker">Upcoming booking</p>
        <h2>{booking ? { court: "Court booking", lesson: "Coaching lesson", class: "Class booking" }[booking.item.kind] : "Your bookings"}</h2>
        <p>{bookings.loading ? "Loading bookings…" : bookings.error ? "Bookings are unavailable right now." :
          booking ? <DashboardTime value={booking.startsAt} timeZone={booking.timezone} /> : "No upcoming bookings."}</p>
        <Link className="cs-product-button cs-product-ghost" href="/bookings">My bookings</Link>
      </article>
    </div>
    {playerKey && <>
      <div className="cs-home-widgets">
        <article className="cs-dashboard-card">
          <p className="cs-product-kicker">Courtside Elo</p>
          <h2 className="cs-dashboard-number">{profile.data?.courtsideRating?.toLocaleString() ?? "—"}</h2>
          <p>{profile.loading ? "Loading your rating…" : profile.error ? "Rating unavailable." :
            profile.data ? profile.data.ratingConfidence === "provisional" ? "Provisional rating" : "Established rating" : "Set up your Player Card to see your rating."}</p>
          <Link href="/analytics">View analytics</Link>
        </article>
        <article className="cs-dashboard-card">
          <p className="cs-product-kicker">On-court activity</p>
          <h2>Recent sessions</h2>
          <p>{sessions.loading ? "Loading your activity…" : sessions.error ? "Activity unavailable." :
            sessions.data?.items.length ? <DashboardTime value={sessions.data.items[0].startsAt} /> : "No sessions logged yet."}</p>
          <Link href="/feed">View activity</Link>
        </article>
        <article className="cs-dashboard-card cs-dashboard-feature cs-dashboard-coach">
          <p className="cs-product-kicker">AI Coach</p>
          <h2>Review your technique</h2>
          <p>{account?.isMinor ? "Clip analysis is not available on this account." : "Open AI Coach to upload a clip or review your latest analysis."}</p>
          <Link className="cs-product-button" href="/ai-coach">Open AI Coach</Link>
        </article>
      </div>
      <article className="cs-dashboard-card">
        <div className="cs-row cs-between"><h2>From your feed</h2><Link className="cs-product-button cs-product-ghost" href="/feed">See all</Link></div>
        {feed.loading ? <p>Loading your feed…</p> : feed.error ? <p>Your feed is unavailable right now.</p> :
          feed.data?.items.length ? <ul className="cs-list cs-dashboard-list">
            {feed.data.items.map((post) => <li key={post.id}><div><strong>{post.authorDisplayName}</strong><p>{post.text}</p></div>
              <DashboardTime value={post.createdAt} /></li>)}
          </ul> : <p>No posts to show yet.</p>}
      </article>
    </>}
  </>;
}

export function DashboardTime({ value, timeZone }: { value: string; timeZone?: string }) {
  return <time dateTime={value}>{new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(value))}</time>;
}
