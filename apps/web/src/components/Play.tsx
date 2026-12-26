"use client";

import { Badge, Button, Text } from "@courtside/ui/web";
import { useEffect, useRef, useState } from "react";
import { api, type SinglesMatch } from "@/lib/api";
import { useAccount } from "./AppShell";
import { collect, Panel, useResource } from "./Phase2";
import { PlayGauntlet } from "./PlayGauntlet";
import { PlayLeaderboards } from "./PlayLeaderboards";
import { PlayLeagues } from "./PlayLeagues";
import { matchAction, matchDateTime, matchEvent, matchStatus, opponentName, PlayMatchDetail } from "./PlayMatches";
import { PlayNotice, PlayTabs } from "./PlayShared";

export function Play({ initialLeagueId }: { initialLeagueId?: string }) {
  const account = useAccount();
  const [tab, setTab] = useState("leagues");
  const [matchId, setMatchId] = useState<string>();
  const opener = useRef<HTMLElement | null>(null);
  const refreshOnReturn = useRef(false);
  const viewerId = account?.id ?? "";
  const matches = useResource(async () => {
    await api.play();
    const items = account?.isMinor ? [] : await collect((cursor) => api.matches({ cursor }));
    return { items, checkedAt: Date.now() };
  }, viewerId);
  useEffect(() => {
    if (!matchId && opener.current) {
      if (opener.current.isConnected) opener.current.focus();
      else document.getElementById(`play-tab-${tab}`)?.focus();
      opener.current = null;
    }
  }, [matchId, tab]);

  function openMatch(id: string) {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setMatchId(id);
  }
  function back() {
    setMatchId(undefined);
    if (refreshOnReturn.current) {
      matches.retry();
      refreshOnReturn.current = false;
    }
  }

  const items = matches.data?.items;
  const checkedAt = matches.data?.checkedAt ?? 0;
  const next = items?.find((match) => match.status === "awaiting_confirmation") ??
    items?.filter((match): match is SinglesMatch & { scheduledStartsAt: string } =>
      match.status === "scheduled" && !!match.scheduledStartsAt && Date.parse(match.scheduledStartsAt) >= checkedAt)
      .sort((a, b) => Date.parse(a.scheduledStartsAt) - Date.parse(b.scheduledStartsAt))[0] ??
    items?.find((match) => match.status === "scheduled" || match.status === "unscheduled");
  const otherMatches = items?.filter((match) => match.id !== next?.id) ?? [];

  return <>
    <Text variant="display">Play</Text>
    {matchId && <PlayMatchDetail key={matchId} id={matchId} onBack={back} onUpdated={() => { refreshOnReturn.current = true; }} />}
    <div className={matchId ? undefined : "cs-stack cs-play-hub"} hidden={!!matchId}>
      <aside aria-label="Your next action">
        <Panel>
          <Text variant="heading">Your next match</Text>
          <PlayNotice resource={matches} loading="Loading your matches…" error="We couldn’t load your matches." />
          {matches.loading && <div className="cs-play-skeleton" aria-hidden="true" />}
          {matches.data && !next && <>
            <Text>No matches yet.</Text>
            <div className="cs-cta"><Button onPress={() => {
              setTab("leagues");
              document.getElementById("play-tab-leagues")?.focus();
            }}>Find a league</Button></div>
          </>}
          {next && <>
            <Text>{matchEvent(next)} · {opponentName(next, viewerId)}</Text>
            <div><Badge>{matchStatus(next)}</Badge></div>
            <Text>{next.scheduledStartsAt ? matchDateTime(next.scheduledStartsAt) : "Time not set"}</Text>
            <div className="cs-cta"><Button onPress={() => openMatch(next.id)}>{matchAction(next)}</Button></div>
          </>}
        </Panel>
      </aside>
      <section className="cs-stack" aria-label="Play activities">
        {otherMatches.length > 0 && <section className="cs-stack" aria-label="Other assigned matches">
          <Text variant="heading">Other assigned matches</Text>
          {otherMatches.map((match) => <Panel key={match.id}>
            <Text variant="subheading">{matchEvent(match)} · {opponentName(match, viewerId)}</Text>
            <div><Badge>{matchStatus(match)}</Badge></div>
            <Text>{match.scheduledStartsAt ? matchDateTime(match.scheduledStartsAt) : "Time not set"}</Text>
            <div className="cs-cta"><Button onPress={() => openMatch(match.id)}>{matchAction(match)}</Button></div>
          </Panel>)}
        </section>}
        <PlayTabs label="Play activities" idPrefix="play" value={tab} onChange={setTab} tabs={[
          { id: "leagues", label: "Leagues", content: <PlayLeagues initialLeagueId={initialLeagueId} /> },
          { id: "gauntlet", label: "Gauntlet", content: <PlayGauntlet onOpenMatch={openMatch} /> },
          { id: "leaderboards", label: "Leaderboards", content: <PlayLeaderboards /> },
        ]} />
      </section>
    </div>
  </>;
}
