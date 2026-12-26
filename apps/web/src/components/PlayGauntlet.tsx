"use client";

import { Badge, Button, Text } from "@courtside/ui/web";
import { useState } from "react";
import { api, type GauntletRun } from "@/lib/api";
import { useAccount } from "./AppShell";
import { collect, day, Feedback, Panel, useResource } from "./Phase2";
import { SafetyActions, type SafetyHandoff } from "./PlaySafety";
import { competitionRefused, errorCode, PlayNotice, usePlayWrite } from "./PlayShared";

const active = (run: GauntletRun) => run.status === "matching" || run.status === "in_progress";
const statuses: Record<GauntletRun["status"], string> = {
  matching: "Looking for a match", in_progress: "Run in progress", completed: "Run completed", cancelled: "Run canceled",
};

export function PlayGauntlet({ onOpenMatch, onHidden }: {
  onOpenMatch: (id: string) => void; onHidden: (handoff: SafetyHandoff) => void;
}) {
  const account = useAccount();
  const runs = useResource(() => collect((cursor) => api.gauntletRuns({ cursor })), account && !account.isMinor ? account.id : null);
  const [updates, setUpdates] = useState<Record<string, GauntletRun>>({});
  const [checkingId, setCheckingId] = useState<string>();
  const [feedback, setFeedback] = useState<{ error?: string; status?: string }>({});
  const [refused, setRefused] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const write = usePlayWrite();
  const rows = Object.values({ ...Object.fromEntries(runs.data?.map((run) => [run.id, run]) ?? []), ...updates });
  const current = rows.filter(active);
  const past = rows.filter((run) => !active(run));
  const ineligible = account?.isMinor || refused || competitionRefused(errorCode(runs.error));

  function update(next: GauntletRun) {
    setUpdates((previous) => ({ ...previous, [next.id]: next }));
  }

  function unavailable(id: string) {
    const assigned = rows.find((run) => run.id === id)?.currentMatchId;
    setUpdates({});
    runs.retry();
    setFeedback({ error: "This run is unavailable." });
    if (assigned) onHidden({ target: { kind: "gauntlet_run", id }, blocked: false });
  }

  async function check(id: string) {
    setCheckingId(id);
    setFeedback({});
    try {
      const next = await api.gauntletRun(id);
      update(next);
      setFeedback({ status: `Run status: ${statuses[next.status]}.` });
    } catch (error) {
      if (competitionRefused(errorCode(error))) setRefused(true);
      else if (errorCode(error) === "GAUNTLET_RUN_NOT_FOUND") unavailable(id);
      else setFeedback({ error: "We couldn’t check this run. Try again." });
    } finally { setCheckingId(undefined); }
  }

  async function change(run?: GauntletRun) {
    setFeedback({});
    setCanceling(!!run);
    try {
      const next = await write.run(run?.id ?? "start", (key) =>
        run ? api.cancelGauntletRun(run.id, key) : api.createGauntletRun(key));
      if (!next) return;
      update(next);
      setFeedback({ status: run ? "Gauntlet run canceled." : "Gauntlet run started." });
    } catch (failure) {
      const code = errorCode(failure);
      if (competitionRefused(code)) setRefused(true);
      else if (run && code === "GAUNTLET_RUN_NOT_FOUND") unavailable(run.id);
      else if (code === "GAUNTLET_RUN_ACTIVE" || code === "GAUNTLET_RUN_STATE_CONFLICT") {
        setUpdates({});
        runs.retry();
        setFeedback({ error: "Your Gauntlet runs changed. Review the latest status." });
      } else setFeedback({ error: "We couldn’t update your Gauntlet run. Try again." });
    }
  }

  function card(run: GauntletRun) {
    return <Panel key={run.id}>
      <div className="cs-row cs-between"><Text>Started {day(run.createdAt)}</Text><Badge>{statuses[run.status]}</Badge></div>
      <Text>Completed matches: {run.completedMatches}</Text>
      {(run.currentMatchId || active(run)) && <div className="cs-row cs-cta">
        {run.currentMatchId && <Button onPress={() => onOpenMatch(run.currentMatchId!)}>View match</Button>}
        {active(run) && <Button variant="secondary" loading={checkingId === run.id} disabled={write.busy || !!checkingId} onPress={() => check(run.id)}>Check status</Button>}
        {run.status === "matching" && !run.currentMatchId &&
          <Button variant="ghost" disabled={write.busy || !!checkingId} onPress={() => change(run)}>Cancel search</Button>}
      </div>}
      {run.currentMatchId && <SafetyActions target={{ kind: "gauntlet_run", id: run.id }} onBlocked={onHidden} />}
    </Panel>;
  }

  return <>
    <Text variant="heading">Gauntlet</Text>
    {ineligible ? <Text>This account isn’t eligible to play Gauntlet.</Text> : <>
      <PlayNotice resource={runs} loading="Loading Gauntlet…" error="We couldn’t load your Gauntlet runs." />
      {runs.data && current.length === 0 && <div className="cs-cta"><Button loading={write.busy} onPress={() => change()}>Start a run</Button></div>}
      {runs.data && rows.length === 0 && <Text>No Gauntlet runs yet.</Text>}
      {current.length > 0 && <><Text variant="subheading">Active runs</Text>{current.map(card)}</>}
      {past.length > 0 && <><Text variant="subheading">Past runs</Text>{past.map(card)}</>}
      <Feedback loading={write.busy ? (canceling ? "Canceling search" : "Starting run") : undefined} {...feedback} />
    </>}
  </>;
}
