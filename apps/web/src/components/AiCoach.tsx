"use client";

import { Button, Text } from "@courtside/ui/web";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { api, uploadAiCoachClip, type ClipJob, type ClipUpload } from "@/lib/api";
import { clipDuration, clipSize, fetchConsentNotice, readClipDuration, retryAt, validateClip, type ClipPolicy, type ConsentNotice } from "@/lib/ai-coach";
import { AuthError } from "@/lib/auth";
import { useAccount } from "./AppShell";
import { AiCoachFeedback } from "./AiCoachFeedback";
import { Confirm, Feedback, Locked, Panel, StepTitle } from "./Phase2";
import "./ai-coach.css";

type Attempt = { uploadKey: string; jobKey: string; upload?: ClipUpload };
type Selection = { file: File; durationMs: number | null; checking?: boolean; error?: string };
type Work = "upload" | "admit" | "consent" | null;
type Action = "revoke" | "deleteClip" | "deleteJob";
type Notice = { code?: string; message?: string; retry?: boolean; retryAt?: number };
type Current = { jobId?: string; uploadId?: string; pending?: { uploadId: string; jobKey: string }; limit?: Notice };

const isMinorCode = (code?: string) => code === "AGE_INELIGIBLE" || code === "MINOR_AI_COACH_RESTRICTED";
const needsConsent = (code?: string) => code === "CONSENT_REQUIRED" || code === "CONSENT_VERSION_MISMATCH";
const activeJob = (job?: ClipJob) => !job || job.status === "queued" || job.status === "running";
const pollError = "We couldn't check your analysis. Don't upload again.";
const restrictedMessage = (code: string) => code === "AGE_INELIGIBLE" ? "Clip analysis requires age screening." : "Clip analysis is available only to adults.";
const consentMismatchMessage = "The AI Coach consent notice has changed. Review it and agree again.";
const offlineMessage = "You're offline. Check your connection and try again.";
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });

function storedCurrent(key: string): Current {
  try { return JSON.parse(sessionStorage.getItem(key) ?? "{}") ?? {}; } catch { return {}; }
}

function useClipJob(id?: string) {
  const [job, setJob] = useState<ClipJob>();
  const [error, setError] = useState<{ id: string; code?: string }>();
  const refresh = useRef<() => void>(() => {});
  const invalidate = useRef<(code: string) => void>(() => {});
  useEffect(() => {
    if (!id) return;
    let disposed = false;
    let inFlight = false;
    let terminal = false;
    let invalidated = false;
    let timer: ReturnType<typeof setTimeout>;
    const active = () => !disposed && !terminal && !document.hidden && navigator.onLine;
    const check = async () => {
      clearTimeout(timer);
      if (!active() || inFlight) return;
      inFlight = true;
      try {
        const result = await api.getAiCoachClipJob(id);
        if (disposed || invalidated) return;
        terminal = !activeJob(result);
        setJob(result);
        setError(undefined);
      } catch (failure) {
        if (!disposed) {
          const code = failure instanceof AuthError ? failure.code : undefined;
          terminal = isMinorCode(code) || code === "AI_COACH_JOB_NOT_FOUND";
          if (terminal) setJob(undefined);
          setError((previous) => previous?.id === id && previous.code === code ? previous : { id, code });
        }
      } finally {
        inFlight = false;
        if (active()) timer = setTimeout(check, 3_000);
      }
    };
    const visibility = () => { if (active()) void check(); else clearTimeout(timer); };
    refresh.current = () => {
      if (invalidated) invalidated = terminal = false;
      void check();
    };
    invalidate.current = (code) => {
      invalidated = terminal = true;
      clearTimeout(timer);
      setJob(undefined);
      setError({ id, code });
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("online", visibility);
    window.addEventListener("offline", visibility);
    void check();
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("online", visibility);
      window.removeEventListener("offline", visibility);
      refresh.current = () => {};
      invalidate.current = () => {};
    };
  }, [id]);
  return { job: job?.id === id ? job : undefined, error: error?.id === id ? error : undefined,
    refresh: () => refresh.current(), invalidate: (code: string) => invalidate.current(code) };
}

function jobStatus(job?: ClipJob) {
  if (!job) return "Checking analysis status…";
  if (job.status === "queued") return "Waiting to analyze";
  if (job.status === "running") return "Analyzing your clip";
  if (job.status === "succeeded") return "Analysis ready.";
  if (job.failureCode === "CONSENT_REVOKED") return "Consent was withdrawn.";
  if (job.status === "expired" || job.failureCode === "DEADLINE_EXCEEDED") return "Analysis took too long.";
  return "We couldn't analyze this clip.";
}

function submissionNotice(error: unknown, starting: boolean): Notice {
  const code = error instanceof AuthError ? error.code : undefined;
  const retry = error instanceof AuthError ? retryAt(error.retryAfter) : undefined;
  if (!code && !navigator.onLine) return { message: offlineMessage, retry: true };
  if (code === "CONSENT_VERSION_MISMATCH") return { code, message: consentMismatchMessage };
  if (isMinorCode(code) || needsConsent(code) || code === "ENTITLEMENT_REQUIRED") return { code };
  if (code === "AI_COACH_QUOTA_EXHAUSTED") return { code, message: "You've used this month's analyses.", retryAt: retry };
  if (code === "AI_COACH_USER_SPEND_CAP") return { code, message: "Analysis has reached your account's monthly limit.", retryAt: retry };
  if (code === "AI_COACH_CAPACITY_UNAVAILABLE") return { code, message: "Analysis is temporarily unavailable.", retryAt: retry, retry: true };
  if (code === "RATE_LIMITED") return { code, message: "Too many requests. Try again later.", retryAt: retry, retry: true };
  if (code === "CLIP_INVALID") return { code, message: "This clip doesn't meet the analysis requirements." };
  if (code === "CLIP_UPLOAD_INCOMPLETE") return { code, message: "The upload isn't complete.", retry: true };
  if (code === "CLIP_UPLOAD_CONSUMED") return { code, message: "This upload was already used." };
  if (code === "CLIP_UPLOAD_NOT_FOUND") return { code, message: "This clip is unavailable." };
  if (code === "CLIP_UPLOAD_EXPIRED") return { code, message: "The upload expired. Upload the clip again.", retry: true };
  return { code, message: starting ? "We couldn't start your analysis." : "We couldn't upload your clip.", retryAt: retry, retry: true };
}

const actionInfo = {
  revoke: ["Withdraw AI Coach consent?", "Withdraw consent", "This stops AI Coach processing and playback for clips covered by this consent. It does not delete your clips. Use Delete clip to remove one.", "Consent withdrawn.", "Withdrawing consent…"],
  deleteClip: ["Delete this clip?", "Delete clip", "This deletes the source clip and its analysis and feedback.", "Clip deleted.", "Deleting clip…"],
  deleteJob: ["Delete this analysis?", "Delete analysis", "This deletes the analysis and feedback, but does not delete the source clip.", "Analysis deleted.", "Deleting analysis…"],
} as const;

export function AiCoach({ policy }: { policy: ClipPolicy | null }) {
  const account = useAccount();
  return <AiCoachSession key={account?.id} accountId={account?.id} isMinor={!!account?.isMinor} policy={policy} />;
}

function AiCoachSession({ accountId, isMinor, policy }: { accountId?: string; isMinor: boolean; policy: ClipPolicy | null }) {
  const storageKey = `courtside:ai-coach:${accountId}`;
  const [current, setCurrent] = useState<Current>(() => accountId ? storedCurrent(storageKey) : {});
  const [selection, setSelection] = useState<Selection>();
  const [validating, setValidating] = useState(false);
  const [work, setWork] = useState<Work>(null);
  const [percent, setPercent] = useState<number>();
  const [notice, setNotice] = useState<Notice>(current.limit ?? {});
  const [announcement, announce] = useState("");
  const [cooldown, setCooldown] = useState(() => current.limit?.retryAt && current.limit.retryAt > Date.now() ? current.limit.retryAt : undefined);
  const [feedback, setFeedback] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [consent, setConsent] = useState({ video: false, health: false });
  const [consentNotice, setConsentNotice] = useState<ConsentNotice>();
  const [staleVersion, setStaleVersion] = useState<string>();
  const [noticeUnavailable, setNoticeUnavailable] = useState(false);
  const [noticeRevision, setNoticeRevision] = useState(0);
  const [action, setAction] = useState<Action>();
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [pendingUploadId, setPendingUploadId] = useState<string>();
  const attempt = useRef<Attempt>(null);
  const consentKey = useRef<string>(null);
  const actionKey = useRef<string>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const metadata = useRef<AbortController>(null);
  const transfer = useRef<AbortController>(null);
  const [restriction, setRestriction] = useState<string>();
  const [consentFailures, setConsentFailures] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const focused = useRef<Element>(null);
  const consentError = useRef<HTMLDivElement>(null);
  const { job, error: statusError, refresh, invalidate } = useClipJob(isMinor ? undefined : current.jobId);
  if (statusError?.code && isMinorCode(statusError.code) && restriction !== statusError.code) setRestriction(statusError.code);
  const restricted = isMinor ? "MINOR_AI_COACH_RESTRICTED" : restriction;
  const minor = !!restricted;
  const incomplete = notice.code === "CLIP_UPLOAD_INCOMPLETE";
  const locked = notice.code === "ENTITLEMENT_REQUIRED";
  const consentRequired = needsConsent(notice.code);
  const uploadId = job?.uploadId ?? pendingUploadId ?? current.uploadId;
  const awaitingAdmission = !!current.pending;
  const showConsent = !current.jobId && !restricted && !locked && consentRequired && !!policy;

  useEffect(() => {
    if (!showConsent || consentNotice) return;
    let active = true;
    void fetchConsentNotice(staleVersion).then((updated) => {
      if (!active) return;
      setConsentNotice(updated);
      setNoticeUnavailable(!updated);
    });
    return () => { active = false; };
  }, [showConsent, consentNotice, staleVersion, noticeRevision]);

  useEffect(() => {
    const node = focused.current;
    if (node && document.activeElement === document.body && (!node.isConnected || node.matches(":disabled"))) {
      root.current?.querySelector<HTMLElement>("h2[tabindex]")?.focus();
    }
  });

  useEffect(() => {
    if (consentFailures) consentError.current?.focus();
  }, [consentFailures]);

  useEffect(() => () => {
    metadata.current?.abort();
    transfer.current?.abort();
  }, []);

  useEffect(() => {
    if (!cooldown) return;
    let timer: ReturnType<typeof setTimeout>;
    function waitForCooldown() {
      const remaining = cooldown! - Date.now();
      if (remaining <= 0) setCooldown(undefined);
      else timer = setTimeout(waitForCooldown, Math.min(2_147_483_647, remaining));
    }
    timer = setTimeout(waitForCooldown, Math.min(2_147_483_647, Math.max(0, cooldown - Date.now())));
    return () => clearTimeout(timer);
  }, [cooldown]);

  function remember(next: Current) {
    setCurrent(next);
    if (accountId) {
      try { sessionStorage.setItem(storageKey, JSON.stringify(next)); } catch {}
    }
  }

  function dropStaleConsent() {
    consentKey.current = null;
    setConsent({ video: false, health: false });
    if (consentNotice) setStaleVersion(consentNotice.version);
    setConsentNotice(undefined);
    setNoticeUnavailable(false);
  }

  async function selectClip(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !policy) return;
    metadata.current?.abort();
    const reader = new AbortController();
    metadata.current = reader;
    const retryable = !!(current.pending || attempt.current?.upload);
    const replace = () => {
      if (current.pending) remember({ uploadId: current.pending.uploadId });
      attempt.current = { uploadKey: crypto.randomUUID(), jobKey: crypto.randomUUID() };
      setPendingUploadId(undefined);
      setNotice({});
      announce("");
    };
    let error = validateClip(file, null, policy);
    let durationMs: number | null = null;
    setValidating(retryable && !error);
    if (!retryable) {
      replace();
      setSelection({ file, durationMs, error, checking: !error });
    }
    if (!error) {
      durationMs = await readClipDuration(file, reader.signal).catch(() => null);
      if (reader.signal.aborted) return;
      setValidating(false);
      error = validateClip(file, durationMs, policy);
    }
    if (retryable) {
      if (error) return setNotice((previous) => ({ ...previous, message: error }));
      replace();
    }
    setSelection({ file, durationMs, error });
  }

  async function submit() {
    let pending = current.pending;
    if (work || validating || transfer.current || cooldown || (!pending && (!selection || selection.error || selection.checking))) return;
    const submission = pending ? attempt.current : attempt.current ??= { uploadKey: crypto.randomUUID(), jobKey: crypto.randomUUID() };
    setNotice({});
    setPercent(undefined);
    const controller = new AbortController();
    transfer.current = controller;
    try {
      if (!pending && selection && submission) {
        setWork("upload");
        announce("Preparing upload…");
        if (submission.upload && Date.parse(submission.upload.expiresAt) <= Date.now()) {
          submission.upload = undefined;
          submission.uploadKey = crypto.randomUUID();
          submission.jobKey = crypto.randomUUID();
          setPendingUploadId(undefined);
        }
        submission.upload ??= await api.createAiCoachClipUpload({ contentType: selection.file.type, sizeBytes: selection.file.size }, submission.uploadKey);
        setPendingUploadId(submission.upload.id);
        announce("Uploading clip…");
        await uploadAiCoachClip(submission.upload, selection.file, controller.signal, setPercent);
        controller.signal.throwIfAborted();
        pending = { uploadId: submission.upload.id, jobKey: submission.jobKey };
        remember({ uploadId: pending.uploadId, pending });
      }
      if (!pending) return;
      setWork("admit");
      announce("Starting analysis…");
      const admitted = await api.createAiCoachClipJob({ uploadId: pending.uploadId }, pending.jobKey);
      remember({ jobId: admitted.jobId, uploadId: pending.uploadId });
      attempt.current = null;
      setSelection(undefined);
      setPendingUploadId(undefined);
      setRevoked(false);
      announce("Clip uploaded. Analysis started.");
    } catch (failure) {
      if (controller.signal.aborted) announce("Upload canceled.");
      else {
        const next = submissionNotice(failure, !!pending);
        if (next.code && isMinorCode(next.code)) setRestriction(next.code);
        if (needsConsent(next.code)) setConsentFailures((count) => count + 1);
        if (next.code === "CONSENT_VERSION_MISMATCH") dropStaleConsent();
        if (next.code === "CLIP_UPLOAD_EXPIRED") {
          if (submission) Object.assign(submission, { upload: undefined, uploadKey: crypto.randomUUID(), jobKey: crypto.randomUUID() });
          remember({ uploadId: pending?.uploadId });
          setPendingUploadId(undefined);
        } else if (next.code === "CLIP_UPLOAD_INCOMPLETE") {
          if (selection) remember({ uploadId: pending?.uploadId });
        } else if (next.code === "CLIP_UPLOAD_CONSUMED" || next.code === "CLIP_UPLOAD_NOT_FOUND") {
          remember(next.code === "CLIP_UPLOAD_CONSUMED" ? { uploadId: pending?.uploadId } : {});
          attempt.current = null;
          setPendingUploadId(undefined);
          setSelection(undefined);
        } else if (next.code === "CLIP_INVALID") {
          remember({ uploadId: pending?.uploadId });
        }
        setNotice(next);
        if (next.retryAt) {
          setCooldown(next.retryAt);
          if (pending) remember({ uploadId: pending.uploadId, pending, limit: next });
        }
        announce("");
      }
    } finally {
      transfer.current = null;
      setWork(null);
    }
  }

  async function grant() {
    if (!policy || !consentNotice || !consent.video || !consent.health || work) return;
    setWork("consent");
    announce("Saving consent…");
    try {
      await api.grantAiCoachConsent({ policyVersion: consentNotice.version, video: true, health: true }, consentKey.current ??= crypto.randomUUID());
      consentKey.current = null;
      setConsent({ video: false, health: false });
      setNotice({});
      announce("AI Coach consent saved. You can continue with your clip.");
    } catch (failure) {
      const code = failure instanceof AuthError ? failure.code : undefined;
      announce("");
      if (code && isMinorCode(code)) setRestriction(code);
      if (code === "CONSENT_VERSION_MISMATCH") dropStaleConsent();
      setConsentFailures((count) => count + 1);
      setNotice({ code: isMinorCode(code) || needsConsent(code) ? code : "CONSENT_REQUIRED",
        message: code === "CONSENT_VERSION_MISMATCH" ? consentMismatchMessage : "We couldn't save your consent. Try again." });
    } finally { setWork(null); }
  }

  function openAction(next: Action) {
    if (validating) {
      metadata.current?.abort();
      setValidating(false);
    }
    actionKey.current = crypto.randomUUID();
    setActionError(undefined);
    setAction(next);
  }

  async function confirmAction() {
    if (!action || actionBusy || !actionKey.current) return;
    setActionBusy(true);
    setActionError(undefined);
    try {
      if (action === "revoke") {
        await api.revokeAiCoachConsent(actionKey.current);
        setFeedback(false);
        setRevoked(true);
        setNotice({ code: "CONSENT_REQUIRED" });
        setConsent({ video: false, health: false });
        consentKey.current = null;
        attempt.current = null;
        setPendingUploadId(undefined);
        if (current.pending) {
          remember({ uploadId: current.pending.uploadId });
          setSelection(undefined);
        } else if (pendingUploadId) {
          remember({ ...current, uploadId: pendingUploadId });
        }
        refresh();
      } else if (action === "deleteClip" && uploadId) {
        await api.deleteAiCoachClip(uploadId, actionKey.current);
        remember({});
        attempt.current = null;
        setSelection(undefined);
        setPendingUploadId(undefined);
        setNotice({});
        setFeedback(false);
      } else if (action === "deleteJob" && current.jobId) {
        await api.deleteAiCoachClipJob(current.jobId, actionKey.current);
        remember({ uploadId });
        setFeedback(false);
      }
      announce(actionInfo[action][3]);
      setAction(undefined);
    } catch (failure) {
      const clipUnavailable = failure instanceof AuthError && failure.code === "CLIP_UPLOAD_NOT_FOUND";
      setActionError(action === "revoke" ? "We couldn't withdraw your consent. Try again." : action === "deleteClip" ?
        clipUnavailable ? "This clip is unavailable." : "We couldn't delete this clip. Try again." : "We couldn't delete this analysis. Try again.");
    } finally { setActionBusy(false); }
  }

  function startOver() {
    setFeedback(false);
    setNotice(revoked ? { code: "CONSENT_REQUIRED" } : {});
    remember({});
  }

  const showProgress = !!current.jobId || (!selection && !awaitingAdmission && !minor && !locked && !consentRequired);
  return <div ref={root} className="cs-stack" onFocus={(event) => { focused.current = event.target; }}>
    <Text variant="display">AI Coach</Text>
    <Feedback status={announcement || undefined} />
    {feedback && current.jobId && !minor ? <AiCoachFeedback jobId={current.jobId} onBack={() => setFeedback(false)} onDenied={(code) => {
      if (isMinorCode(code)) setRestriction(code);
      else invalidate(code);
      setFeedback(false);
    }} /> :
      !current.jobId && <Panel>
        <h2 className="cs-step-title" tabIndex={-1}>Analyze a clip</h2>
        {restricted ? <Text>{restrictedMessage(restricted)}</Text> : locked ? <Locked name="AI Coach" plan={null} message="Your current plan doesn't include clip analysis." /> :
          !policy && !awaitingAdmission ? <Text>Clip limits are unavailable right now.</Text> : consentRequired && policy ?
            <div className="cs-stack">
              <h3>AI Coach consent</h3>
              {consentNotice && <>
                <Text><span className="cs-consent-text">{consentNotice.text}</span></Text>
                <Text variant="caption">Notice version {consentNotice.version}</Text>
                <label className="cs-row cs-check cs-consent"><input type="checkbox" checked={consent.video} onChange={(event) => setConsent({ ...consent, video: event.target.checked })} /> I agree to video processing.</label>
                <label className="cs-row cs-check cs-consent"><input type="checkbox" checked={consent.health} onChange={(event) => setConsent({ ...consent, health: event.target.checked })} /> I agree to health data processing.</label>
              </>}
              <div ref={consentError} tabIndex={-1}><Feedback error={notice.message} /></div>
              {consentNotice ? <div><Button loading={work === "consent"} disabled={!consent.video || !consent.health} onPress={grant}>{work === "consent" ? "Saving consent…" : "Grant consent"}</Button></div> :
                noticeUnavailable ? <>
                  <Feedback error="The approved consent notice isn't available yet. Try again later." />
                  <div><Button variant="secondary" onPress={() => {
                    setNoticeUnavailable(false);
                    setNoticeRevision((value) => value + 1);
                  }}>Reload consent notice</Button></div>
                </> : <Feedback loading="Loading consent notice…" />}
            </div> :
            <>
              {policy && <Text>Accepted formats: {policy.contentTypes.join(", ")}. Up to {clipSize(policy.maxBytes)}. Up to {clipDuration(policy.maxDurationMs)}.</Text>}
              {policy && <input ref={fileInput} type="file" aria-label="Choose video file" accept={policy.contentTypes.join(",")} hidden onChange={selectClip} />}
              {awaitingAdmission && !selection && <Text>{incomplete ? "Choose the file again to re-upload it, or try again if the transfer has finished." : "Your clip was uploaded. Check whether analysis started before uploading again."}</Text>}
              {selection && <dl className="cs-stack">
                <div><dt>File</dt><dd>{selection.file.name}</dd></div>
                <div><dt>Size</dt><dd>{clipSize(selection.file.size)}</dd></div>
                <div><dt>Duration</dt><dd>{selection.checking ? "Checking duration…" : selection.durationMs === null ? "Unavailable" : clipDuration(selection.durationMs)}</dd></div>
              </dl>}
              <div className="cs-row cs-cta">
                {policy && <Button variant={selection ? "secondary" : undefined} disabled={!!work || (awaitingAdmission && !incomplete)} onPress={() => fileInput.current?.click()}>
                  {selection ? "Choose another clip" : incomplete ? "Choose a file to re-upload" : "Choose a clip"}
                </Button>}
                {(selection || awaitingAdmission) && !work && !selection?.error && <Button disabled={validating || selection?.checking || !!cooldown || notice.code === "CLIP_INVALID" || (consentRequired && !policy)} onPress={submit}>
                  {notice.retry ? "Try again" : awaitingAdmission ? "Start analysis" : "Upload clip"}
                </Button>}
                {work === "upload" && <Button variant="secondary" onPress={() => transfer.current?.abort()}>Cancel upload</Button>}
              </div>
              {work === "upload" && percent !== undefined && <progress className="cs-clip-progress" max={100} value={percent} aria-label={`Uploading clip, ${percent}%`} />}
              {validating && <Text>Checking duration…</Text>}
              <Feedback error={selection?.error ?? notice.message} />
              {notice.code === "AI_COACH_QUOTA_EXHAUSTED" && notice.retryAt && <Text>Resets {new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeZone: "UTC" }).format(notice.retryAt)}.</Text>}
            </>}
      </Panel>}
    {(!feedback || minor) && showProgress && <Panel>
      {current.jobId ? <StepTitle>Clip analysis</StepTitle> : <h2 className="cs-step-title">Clip analysis</h2>}
      {current.jobId ?
        <>
          <Feedback status={!restricted && !statusError ? jobStatus(job) : undefined} error={restricted ? restrictedMessage(restricted) : !statusError ? undefined :
            statusError.code === "AI_COACH_JOB_NOT_FOUND" ? "This analysis is unavailable." :
              statusError.code === "AI_COACH_FEEDBACK_UNAVAILABLE" ? "Feedback isn't available." : navigator.onLine ? pollError : offlineMessage} />
          {!minor && <>
            {job && activeJob(job) && <Text>Submitted at {clock.format(new Date(job.admittedAt))}. Analysis deadline {clock.format(new Date(job.deadlineAt))}.</Text>}
            <div className="cs-row cs-cta">
              {statusError?.code !== "AI_COACH_JOB_NOT_FOUND" && activeJob(job) && <Button variant="secondary" onPress={refresh}>Check status</Button>}
              {job?.status === "succeeded" && !revoked && <Button onPress={() => setFeedback(true)}>View feedback</Button>}
              {job?.status === "succeeded" && revoked && <Text>Feedback is no longer available because you withdrew consent.</Text>}
              {(job && !activeJob(job) || statusError?.code === "AI_COACH_JOB_NOT_FOUND") && <Button variant="secondary" onPress={startOver}>Analyze another clip</Button>}
            </div>
          </>}
        </> : restricted ? <Text>{restrictedMessage(restricted)}</Text> :
          <><Text>Choose a clip to start.</Text><div><Button variant="secondary" disabled={!policy} onPress={() => fileInput.current?.click()}>Analyze a clip</Button></div></>}
    </Panel>}
    <Panel>
      <h2 className="cs-step-title">AI Coach privacy</h2>
      <div className="cs-row cs-cta">
        <Button variant="secondary" disabled={!!work} onPress={() => openAction("revoke")}>Withdraw consent</Button>
        {uploadId && <Button variant="secondary" disabled={!!work} onPress={() => openAction("deleteClip")}>Delete clip</Button>}
        {current.jobId && <Button variant="secondary" onPress={() => openAction("deleteJob")}>Delete analysis</Button>}
      </div>
    </Panel>
    {action && <Confirm title={actionInfo[action][0]} confirm={actionInfo[action][1]} busy={actionBusy} busyLabel={actionInfo[action][4]} onConfirm={confirmAction} onClose={() => setAction(undefined)}>
      <Text>{actionInfo[action][2]}</Text>
      <Feedback error={actionError} />
    </Confirm>}
  </div>;
}
