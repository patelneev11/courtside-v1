"use client";

import { Button, Text } from "@courtside/ui/web";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { api, type CreateSafetyReportInput, type SafetyTarget } from "@/lib/api";
import { Confirm, Feedback, Panel, SelectField, StepTitle } from "./Phase2";
import { errorCode, usePlayWrite } from "./PlayShared";

export type SafetyHandoff = { target: SafetyTarget; blocked: boolean };

const reasons = [["", "Choose a reason"], ["harassment", "Harassment"], ["unsafe_conduct", "Unsafe conduct"],
  ["inappropriate_content", "Inappropriate content"], ["other", "Other"]] as const;
const safetyError = (failure: unknown, fallback: string) =>
  errorCode(failure) === "SAFETY_TARGET_NOT_FOUND" ? "This item is unavailable." : fallback;

function ReportForm({ target, takeFocus }: { target: SafetyTarget; takeFocus?: boolean }) {
  const detailsId = useId();
  const form = useRef<HTMLFormElement>(null);
  const [reason, setReason] = useState("");
  const [details, setDetails] = useState("");
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const write = usePlayWrite();

  useEffect(() => {
    if (takeFocus) form.current?.querySelector("select")?.focus();
  }, [takeFocus]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reason) {
      setError("Choose a reason.");
      event.currentTarget.querySelector("select")?.focus();
      return;
    }
    setError("");
    const input: CreateSafetyReportInput = { target, reason: reason as CreateSafetyReportInput["reason"],
      ...(details.trim() && { details: details.trim() }) };
    try {
      if (await write.run(JSON.stringify(input), (key) => api.createSafetyReport(input, key))) setSent(true);
    } catch (failure) {
      setError(safetyError(failure, "We couldn’t send your report. Try again."));
    }
  }

  return <div className="cs-stack" tabIndex={-1}>
    {!sent && <form ref={form} className="cs-stack" aria-label="Report" onSubmit={send} noValidate>
      <SelectField label="Reason" value={reason} onChange={setReason} options={reasons} />
      <div className="cs-field">
        <label htmlFor={detailsId}>Details (optional)</label>
        <textarea id={detailsId} rows={4} maxLength={2000} value={details} onChange={(event) => setDetails(event.target.value)} />
      </div>
      <div className="cs-cta"><Button type="submit" loading={write.busy}>Send report</Button></div>
    </form>}
    <Feedback loading={write.busy ? "Sending report" : undefined} status={sent ? "Report sent." : undefined} error={error} />
  </div>;
}

export function SafetyActions({ target, onBlocked }: { target: SafetyTarget; onBlocked: (handoff: SafetyHandoff) => void }) {
  const [reporting, setReporting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const write = usePlayWrite();

  async function block() {
    setError("");
    try {
      if (await write.run("block", (key) => api.createSafetyBlock(target, key))) onBlocked({ target, blocked: true });
    } catch (failure) {
      setError(safetyError(failure, "We couldn’t block this player. Try again."));
    }
  }

  return <div className="cs-stack" tabIndex={-1}>
    <div className="cs-row cs-cta">
      <Button variant="ghost" onPress={() => { setError(""); setConfirming(true); }}>Block player</Button>
      <Button variant="ghost" onPress={() => setReporting(!reporting)}>Report</Button>
    </div>
    {reporting && <ReportForm target={target} />}
    {confirming && <Confirm title="Block this player?" confirm="Block player" busyLabel="Blocking" busy={write.busy}
      onConfirm={() => void block()} onClose={() => setConfirming(false)}>
      <Text>Blocking hides this player and your shared fixtures. It doesn’t forfeit a match.</Text>
      <Feedback error={error} />
    </Confirm>}
  </div>;
}

// Report-only view for a fixture a block has hidden. It must not show or fetch anything about the fixture.
export function ReportHandoff({ handoff, onDone }: { handoff: SafetyHandoff; onDone: () => void }) {
  const [reporting, setReporting] = useState(false);
  return <Panel>
    <StepTitle>{handoff.blocked ? "Player blocked" :
      `This ${handoff.target.kind === "gauntlet_run" ? "run" : "match"} is unavailable.`}</StepTitle>
    {handoff.blocked && <div role="status">Player blocked.</div>}
    {reporting ? <ReportForm target={handoff.target} takeFocus /> :
      <div className="cs-cta"><Button variant="secondary" onPress={() => setReporting(true)}>Report</Button></div>}
    <div className="cs-cta"><Button variant="ghost" onPress={onDone}>Done</Button></div>
  </Panel>;
}
