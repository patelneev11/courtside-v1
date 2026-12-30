"use client";

import Link from "next/link";
import { api } from "@/lib/api";
import { useAccount } from "./AppShell";
import { ResourceNotice, useResource } from "./Phase2";
import { ProductHeader } from "./ProductHeader";

const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });

export function Analytics() {
  const account = useAccount();
  const playerKey = account?.roles.includes("player") ? account.id : null;
  const rating = useResource(() => api.ratingHistory({ limit: 12 }), playerKey);
  const sessions = useResource(() => api.sessions({ limit: 10 }), playerKey);
  const recent = sessions.data?.items ?? [];
  const minutes = Math.round(recent.reduce((total, session) => total + Date.parse(session.endsAt) - Date.parse(session.startsAt), 0) / 60_000);
  const history = rating.data?.items ?? [];

  return <>
    <ProductHeader title="Analytics" kicker="Playstyle and performance" onSessionLogged={sessions.retry} />
    {!playerKey ? <article className="cs-dashboard-card"><p>Analytics are available to player accounts.</p></article> : <>
      <div className="cs-home-lead">
        <article className="cs-dashboard-card cs-dashboard-feature">
          <p className="cs-product-kicker">Your performance</p>
          <h2>Courtside Elo</h2>
          <p className="cs-dashboard-number">{rating.data?.courtsideRating.toLocaleString() ?? "—"}</p>
          {rating.data && <p>{rating.data.ratingConfidence === "provisional" ? "Provisional rating" : "Established rating"}</p>}
          <ResourceNotice resource={rating} loading="Loading your rating…" error="Your rating is unavailable." />
          <Link className="cs-product-button" href="/profile">Open Player Card</Link>
        </article>
        <div className="cs-stack">
          <article className="cs-dashboard-card"><p className="cs-dashboard-number">{sessions.data ? recent.length : "—"}</p><h2>Recent logged sessions</h2>
            <p>Up to your last 10 entries.</p></article>
          <article className="cs-dashboard-card"><p className="cs-dashboard-number">{sessions.data ? minutes : "—"}</p><h2>Minutes logged</h2>
            <p>Across the sessions shown below.</p></article>
        </div>
      </div>
      <div className="cs-grid">
        <article className="cs-dashboard-card">
          <h2>Rating history</h2>
          {!rating.loading && !rating.error && !history.length && <p>No rated matches yet.</p>}
          {!!history.length && <ul className="cs-list cs-dashboard-list">{history.map((match) => <li key={match.matchId}>
            <time dateTime={match.appliedAt}>{date.format(new Date(match.appliedAt))}</time>
            <span className="cs-metric">{match.ratingBefore.toLocaleString()} → {match.ratingAfter.toLocaleString()}</span>
          </li>)}</ul>}
        </article>
        <article className="cs-dashboard-card">
          <h2>On-court activity</h2>
          <ResourceNotice resource={sessions} loading="Loading your activity…" error="Recent sessions are unavailable." />
          {sessions.data && !recent.length && <p>No sessions logged yet.</p>}
          {!!recent.length && <ul className="cs-list cs-dashboard-list">{recent.map((session) => <li key={session.id}>
            <time dateTime={session.startsAt}>{date.format(new Date(session.startsAt))}</time>
            <span className="cs-metric">{Math.round((Date.parse(session.endsAt) - Date.parse(session.startsAt)) / 60_000)} min</span>
          </li>)}</ul>}
        </article>
      </div>
    </>}
  </>;
}
