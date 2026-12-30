"use client";

import { Badge, Button, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { api, type SinglesMatch } from "@/lib/api";
import { useAccount } from "./AppShell";
import { collect, optionalProfile, Panel, useResource } from "./Phase2";
import { PlayGauntlet } from "./PlayGauntlet";
import { PlayLeaderboards } from "./PlayLeaderboards";
import { PlayLeagues } from "./PlayLeagues";
import { matchAction, matchDateTime, matchEvent, matchStatus, opponentName, PlayMatchDetail } from "./PlayMatches";
import { ReportHandoff, type SafetyHandoff } from "./PlaySafety";
import { competitionRefused, errorCode, PlayNotice, PlayTabs, useKeepFocus } from "./PlayShared";
import { ProductHeader } from "./ProductHeader";

export function Play({ initialLeagueId, initialTab = "leagues" }: { initialLeagueId?: string; initialTab?: "leagues" | "challenges" }) {
  const account = useAccount();
  const requestedTab = useSearchParams().get("tab");
  const tab = requestedTab === "leagues" || requestedTab === "challenges" || requestedTab === "gauntlet" || requestedTab === "leaderboards" ?
    requestedTab : initialTab;
  const [match, setMatch] = useState<{ id: string; tab: typeof tab }>();
  const matchId = match?.tab === tab ? match.id : undefined;
  if (match && !matchId) setMatch(undefined);
  const opener = useRef<{ element: HTMLElement; tab: typeof tab } | null>(null);
  const refreshOnReturn = useRef(false);
  const viewerId = account?.id ?? "";
  const [handoff, setHandoff] = useState<SafetyHandoff>();
  const [safetyRevision, setSafetyRevision] = useState(0);
  const root = useKeepFocus<HTMLDivElement>();
  const overview = useResource(api.play, viewerId);
  const matches = useResource(async () => {
    const items = await collect((cursor) => api.matches({ cursor }));
    return { items, checkedAt: Date.now() };
  }, account && !account.isMinor ? viewerId : null);
  const matchesCode = errorCode(matches.error);
  const profile = useResource(() => optionalProfile(api.player),
    matchesCode === "AGE_INELIGIBLE" && account?.roles.includes("player") && !account.isMinor ? viewerId : null);
  const restricted = !!account?.isMinor || competitionRefused(matchesCode);
  const refreshMatches = useEffectEvent(matches.retry);
  useEffect(() => {
    if (matchId) return;
    if (opener.current?.tab === tab) {
      if (opener.current.element.isConnected) opener.current.element.focus();
      else document.getElementById(`play-tab-${tab}`)?.focus();
    }
    opener.current = null;
    if (refreshOnReturn.current) {
      refreshOnReturn.current = false;
      refreshMatches();
    }
  }, [matchId, tab]);

  function setTab(nextTab: string) {
    if (nextTab === tab) return;
    const url = new URL(window.location.href);
    url.searchParams.set("tab", nextTab);
    window.history.replaceState(null, "", url);
  }

  function openMatch(id: string) {
    opener.current = document.activeElement instanceof HTMLElement ? { element: document.activeElement, tab } : null;
    setMatch({ id, tab });
  }
  function hideFixture(next: SafetyHandoff) {
    setHandoff(next);
    setMatch(undefined);
    opener.current = null;
    refreshOnReturn.current = false;
    matches.retry();
    setSafetyRevision((revision) => revision + 1);
  }

  const items = matches.data?.items;
  const checkedAt = matches.data?.checkedAt ?? 0;
  const next = items?.find((match) => match.status === "awaiting_confirmation") ??
    items?.filter((match): match is SinglesMatch & { scheduledStartsAt: string } =>
      match.status === "scheduled" && !!match.scheduledStartsAt && Date.parse(match.scheduledStartsAt) >= checkedAt)
      .sort((a, b) => Date.parse(a.scheduledStartsAt) - Date.parse(b.scheduledStartsAt))[0] ??
    items?.find((match) => match.status === "scheduled" || match.status === "unscheduled");
  const otherMatches = items?.filter((match) => match.id !== next?.id) ?? [];

  return <div ref={root} className="cs-stack" tabIndex={-1}>
    <ProductHeader title="Challenge" kicker="Leagues, matches and your activity" />
    <PlayNotice resource={overview} loading="Loading Play…" error="We couldn’t load Play." />
    {handoff && <ReportHandoff key={handoff.target.id} handoff={handoff} onDone={() => setHandoff(undefined)} />}
    {matchId && <PlayMatchDetail key={matchId} id={matchId} onBack={() => setMatch(undefined)} onHidden={hideFixture}
      onUpdated={() => { refreshOnReturn.current = true; }} />}
    <div className={matchId ? undefined : "cs-stack cs-play-hub"} hidden={!!matchId}>
      {restricted ? <aside aria-label="Your next action"><Panel>
        {profile.loading ? <Text>Checking your Player Card…</Text> :
          profile.data === null ? <>
            <Text>Set up your Player Card to play matches. You can still browse leagues and rankings.</Text>
            <div><Link className="cs-link cs-action" href="/profile">Set up Player Card</Link></div>
          </> : <Text>Competition isn’t available for this account. You can still browse leagues and rankings.</Text>}
      </Panel></aside> :
      <aside aria-label="Your next action">
        <Panel>
          <Text variant="heading">Your next match</Text>
          <PlayNotice resource={matches} loading="Loading your matches…" error="We couldn’t load your matches." />
          {matches.loading && <div className="cs-play-skeleton" aria-hidden="true" />}
          {items?.length === 0 && <>
            <Text>No matches yet.</Text>
            <div className="cs-cta"><Button onPress={() => {
              setTab("leagues");
              document.getElementById("play-tab-leagues")?.focus();
            }}>Find a league</Button></div>
          </>}
          {otherMatches.length > 0 && !next && <Text>No upcoming matches.</Text>}
          {next && <>
            <Text>{matchEvent(next)} · {opponentName(next, viewerId)}</Text>
            <div><Badge>{matchStatus(next)}</Badge></div>
            <Text>{next.scheduledStartsAt ? matchDateTime(next.scheduledStartsAt) : "Time not set"}</Text>
            <div className="cs-cta"><Button onPress={() => openMatch(next.id)}>{matchAction(next, viewerId)}</Button></div>
          </>}
        </Panel>
      </aside>}
      <section className="cs-stack" aria-label="Play activities">
        {otherMatches.length > 0 && <section className="cs-stack" aria-label="Other assigned matches">
          <Text variant="heading">Other assigned matches</Text>
          {otherMatches.map((match) => <Panel key={match.id}>
            <Text variant="subheading">{matchEvent(match)} · {opponentName(match, viewerId)}</Text>
            <div><Badge>{matchStatus(match)}</Badge></div>
            <Text>{match.scheduledStartsAt ? matchDateTime(match.scheduledStartsAt) : "Time not set"}</Text>
            <div className="cs-cta"><Button onPress={() => openMatch(match.id)}>{matchAction(match, viewerId)}</Button></div>
          </Panel>)}
        </section>}
        <PlayTabs key={safetyRevision} label="Play activities" idPrefix="play" value={tab} onChange={setTab} tabs={[
          { id: "challenges", label: "Challenges", content: <Panel>
            <Text variant="heading">Community challenges</Text>
            <Text>Challenge listings and joining or leaving challenges aren’t available yet.</Text>
            <div className="cs-cta"><Button variant="secondary" onPress={() => {
              setTab("leaderboards");
              document.getElementById("play-tab-leaderboards")?.focus();
            }}>Browse live leaderboards</Button></div>
          </Panel> },
          { id: "leagues", label: "Leagues", content: <PlayLeagues initialLeagueId={initialLeagueId} restricted={restricted} /> },
          { id: "gauntlet", label: "Gauntlet", content: <PlayGauntlet onOpenMatch={openMatch} onHidden={hideFixture} /> },
          { id: "leaderboards", label: "Leaderboards", content: <PlayLeaderboards restricted={restricted} eligibility={matches} /> },
        ]} />
      </section>
    </div>
  </div>;
}
