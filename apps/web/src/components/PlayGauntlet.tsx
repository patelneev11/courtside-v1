"use client";

import { Badge, Button, Text } from "@courtside/ui/web";
import { useState } from "react";
import { api, type GauntletRun } from "@/lib/api";
import { useAccount } from "./AppShell";
import { collect, day, Feedback, Panel, useResource } from "./Phase2";
import { competitionRefused, errorCode, PlayNotice, usePlayWrite } from "./PlayShared";

const active = (run: GauntletRun) => run.status === "matching" || run.status === "in_progress";
const statuses: Record<GauntletRun["status"], string> = {
  matching: "Matching", in_progress: "In progress", completed: "Completed", cancelled: "Cancelled",
};

export function PlayGauntlet({ onOpenMatch }: { onOpenMatch: (id: string) => void }) {
  const account = useAccount();
  const runs = useResource(() => collect((cursor) => api.gauntletRuns({ cursor })), account && !account.isMinor ? account.id : null);
  const [updates, setUpdates] = useState<Record<string, GauntletRun>>({});
  const [checkingId, setCheckingId] = useState<string>();
  const [feedback, setFeedback] = useState<{ error?: string; status?: string }>({});
  const [refused, setRefused] = useState(false);
  const write = usePlayWrite();
  const rows = Object.values({ ...Object.fromEntries(runs.data?.map((run) => [run.id, run]) ?? []), ...updates });
  const current = rows.filter(active);
  const past = rows.filter((run) => !active(run));
  const ineligible = account?.isMinor || refused || competitionRefused(errorCode(runs.error));

  function update(next: GauntletRun) {
    setUpdates((previous) => ({ ...previous, [next.id]: next }));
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
      else setFeedback({ error: "We couldn’t check this run. Try again." });
    } finally { setCheckingId(undefined); }
  }

  async function change(run?: GauntletRun) {
    setFeedback({});
    try {
      const next = await write.run(run?.id ?? "start", (key) =>
        run ? api.cancelGauntletRun(run.id, key) : api.createGauntletRun(key));
      if (!next) return;
      update(next);
      setFeedback({ status: run ? "Gauntlet run cancelled." : "Gauntlet run started." });
    } catch (failure) {
      const code = errorCode(failure);
      if (competitionRefused(code)) setRefused(true);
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
          <Button variant="ghost" disabled={write.busy || !!checkingId} onPress={() => change(run)}>Cancel run</Button>}
      </div>}
    </Panel>;
  }

  return <>
    <Text variant="heading">Gauntlet</Text>
    {ineligible ? <Text>This account isn’t eligible to play Gauntlet.</Text> : <>
      <PlayNotice resource={runs} loading="Loading Gauntlet…" error="We couldn’t load your Gauntlet runs." />
      {runs.data && current.length === 0 && <div className="cs-cta"><Button loading={write.busy} onPress={() => change()}>Start a run</Button></div>}
      {runs.data && rows.length === 0 && <Text>No challenges available.</Text>}
      {current.length > 0 && <><Text variant="subheading">Active runs</Text>{current.map(card)}</>}
      {past.length > 0 && <><Text variant="subheading">Past runs</Text>{past.map(card)}</>}
      <Feedback loading={write.busy ? "Updating Gauntlet…" : undefined} {...feedback} />
    </>}
  </>;
}
