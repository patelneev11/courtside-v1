import { useCallback, useEffect, useRef, useState } from "react";
import { Text as NativeText } from "react-native";
import { Button, Card, Text } from "@courtside/ui/native";
import type { Page } from "../api/bookings";
import { cancelRun, getRun, listRuns, startRun, type GauntletRun } from "../api/play";
import { ageRestricted, code, competitionNotice, usePlayRead, usePlayPage, usePlayWrite } from "./play-data";
import { focusPlayTarget, MoreResults, PlayColumn, PlayError, PlayStatus } from "./PlayControls";
import { RouteHeading } from "./RouteHeading";
import { SafetyActions } from "./SafetyActions";

const status: Record<GauntletRun["status"], string> = {
  matching: "Looking for a match", in_progress: "Run in progress", completed: "Run completed", cancelled: "Run canceled",
};

function RunSummary({ run }: { run: GauntletRun }) {
  return <><Text variant="subheading">{status[run.status]}</Text><Text>Completed matches: {run.completedMatches}</Text></>;
}

function RunDetail({ token, runId, onBack, onMatch, onBlocked, onRestricted, safetyRevision }: {
  token: string; runId: string; onBack: () => void; onMatch: (id: string) => void; onBlocked: () => void; onRestricted: () => void;
  safetyRevision?: number;
}) {
  const read = useCallback(() => getRun(token, runId), [token, runId]);
  const current = usePlayRead(read, safetyRevision);
  const write = usePlayWrite();
  const [error, setError] = useState<string>();
  const [hidden, setHidden] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<string>();
  const seen = useRef(new Set<string>());
  const heading = useRef<NativeText>(null);
  const run = current.data;
  const assignment = hidden ? null : run?.currentMatchId;
  useEffect(() => {
    if (assignment && !seen.current.has(assignment)) {
      seen.current.add(assignment);
      setNotice("A match has been assigned.");
    }
  }, [assignment]);

  function refresh() {
    setNotice(undefined);
    setRefreshing(true);
    current.retry();
  }

  function cancel() {
    setError(undefined);
    void write.run(runId, async (key) => {
      const result = await cancelRun(token, runId, key);
      focusPlayTarget(heading.current);
      current.replace(result);
      setNotice(status[result.status]);
    }, (cause) => {
      if (ageRestricted(cause)) onRestricted();
      else if (code(cause) === "GAUNTLET_RUN_NOT_FOUND") {
        focusPlayTarget(heading.current);
        current.reject(cause);
      }
      else if (code(cause) === "GAUNTLET_RUN_STATE_CONFLICT") {
        focusPlayTarget(heading.current);
        setError("This run changed. Check its current status.");
        refresh();
      } else setError("We couldn't cancel your search. Try again.");
    });
  }

  return <PlayColumn>
    <RouteHeading focusRef={heading}>Gauntlet</RouteHeading>
    <Button variant="ghost" onPress={onBack} disabled={write.busy}>Back to Gauntlet runs</Button>
    <PlayStatus>{current.loading ? "Loading Gauntlet…" : notice}</PlayStatus>
    {error && <PlayError focus>{error}</PlayError>}
    {code(current.error) === "GAUNTLET_RUN_NOT_FOUND" ? <PlayError>This run is unavailable.</PlayError>
      : ageRestricted(current.error) ? <PlayError>{competitionNotice}</PlayError>
        : !!current.error && <PlayError onRetry={refresh}>We couldn't load Gauntlet.</PlayError>}
    {run && <Card><PlayColumn>
      <RunSummary run={run} />
      {assignment && <Button onPress={() => onMatch(assignment)}>View match</Button>}
      {run.status === "matching" && !run.currentMatchId && !hidden && <Button loading={write.busy}
        onPress={cancel}>{write.busy ? "Canceling search" : "Cancel search"}</Button>}
    </PlayColumn></Card>}
    {(run || (refreshing && current.loading)) && <Button variant="secondary" loading={current.loading} disabled={write.busy}
      onPress={() => { setError(undefined); refresh(); }}>Check status</Button>}
    <SafetyActions token={token} target={assignment ? { kind: "gauntlet_run", id: runId } : undefined}
      onBlocked={() => { setHidden(true); refresh(); onBlocked(); }}
      onUnavailable={() => { setHidden(true); refresh(); }} />
  </PlayColumn>;
}

export function GauntletScreen({ token, eligible, checkingEligibility, runId, revision, externalSafetyRevision, onBack, onRun, onBackFromRun, onMatch, onRestricted, onBlocked }: {
  token: string; eligible: boolean; checkingEligibility: boolean; runId?: string; revision: number; externalSafetyRevision?: number;
  onBack: () => void; onRun: (id: string) => void; onBackFromRun: () => void; onMatch: (id: string) => void;
  onRestricted: () => void; onBlocked: () => void;
}) {
  const list = useCallback((cursor?: string) => listRuns(token, { cursor }), [token]);
  const page = usePlayPage<GauntletRun, Page<GauntletRun>>(!runId && eligible ? list : undefined, revision);
  const write = usePlayWrite();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const active = page.data?.items.find(({ status }) => status === "matching" || status === "in_progress");

  function start() {
    setError(undefined);
    setNotice(undefined);
    void write.run("start-run", async (key) => {
      const run = await startRun(token, key);
      onRun(run.id);
    }, (cause) => {
      if (ageRestricted(cause)) onRestricted();
      else if (code(cause) === "GAUNTLET_RUN_ACTIVE") {
        setNotice("You already have an active run.");
        page.retry();
      } else setError("We couldn't start a run. Try again.");
    });
  }

  if (runId && eligible) return <RunDetail key={runId} token={token} runId={runId}
    safetyRevision={externalSafetyRevision} onBack={onBackFromRun} onMatch={onMatch} onBlocked={onBlocked} onRestricted={onRestricted} />;
  return <PlayColumn>
    <RouteHeading>Gauntlet</RouteHeading>
    <Button variant="ghost" onPress={onBack}>Back to Play</Button>
    <PlayStatus>{page.loading || checkingEligibility ? "Loading Gauntlet…" : write.busy ? "Starting run"
      : notice ?? (page.data?.items.length === 0 ? "No Gauntlet runs yet." : undefined)}</PlayStatus>
    {!eligible && !checkingEligibility && <Text>{competitionNotice}</Text>}
    {error && <PlayError focus>{error}</PlayError>}
    {ageRestricted(page.error) ? <PlayError>{competitionNotice}</PlayError>
      : !!page.error && <PlayError onRetry={page.retry}>We couldn't load Gauntlet.</PlayError>}
    {page.data?.items.map((run) => <Card key={run.id}><PlayColumn>
      <RunSummary run={run} />
      <Button variant="secondary" onPress={() => { setNotice(undefined); onRun(run.id); }}>View run</Button>
      {run.currentMatchId && <Button variant="secondary" onPress={() => onMatch(run.currentMatchId!)}>View match</Button>}
    </PlayColumn></Card>)}
    <MoreResults page={page} />
    {page.data && !active && !notice && <Button loading={write.busy} onPress={start}>{write.busy ? "Starting run" : "Start a run"}</Button>}
  </PlayColumn>;
}
