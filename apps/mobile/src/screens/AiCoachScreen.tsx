import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Platform, View, type View as ViewType } from "react-native";
import { Alert, Badge, Button, Card, Text, ThemeProvider } from "@courtside/ui/native";
import { spacing, radii } from "@courtside/ui/tokens";
import { hudColors } from "../design/brand";
import {
  createClipJob, createClipUpload, deleteClip, deleteClipJob, getClipJob, grantAiCoachConsent, revokeAiCoachConsent,
  type ClipJob, type ClipUpload,
} from "../api/ai-coach";
import { ApiError } from "../api/client";
import { bookingKey } from "./booking-attempt";
import { ClipFeedbackView } from "./ClipFeedbackView";
import { pickClip, type PickedClip } from "./clip-picker";
import { clipLimits, clipAllowed, clipPolicy, clipSize, fetchConsentNotice, type ConsentNotice } from "./clip-policy";
import { readClipRecord, writeClipRecord, type ClipRecord, type OwnedClip } from "./clip-store";
import { putClip } from "./clip-transfer";
import {
  Checkbox, clipRestriction, clockTime, Confirm, ConfirmTrigger, errorCode, Failure, Progress, retryTime, Status, supportText, useCooldown, useForeground,
} from "./controls";
import { RouteHeading } from "./RouteHeading";

const pollMs = 3000;

const refusals: Record<string, string> = {
  CLIP_UPLOAD_INCOMPLETE: "The upload isn't complete.",
  CLIP_UPLOAD_EXPIRED: "The upload expired.",
  CLIP_UPLOAD_CONSUMED: "This upload was already used.",
  CLIP_UPLOAD_NOT_FOUND: "This clip is unavailable.",
  CLIP_INVALID: "This clip doesn't meet the analysis requirements.",
  CLIP_UPLOAD_UNAVAILABLE: "Uploads are temporarily unavailable. Your clip is still selected.",
  RATE_LIMITED: "Too many requests. Try again later.",
  AI_COACH_QUOTA_EXHAUSTED: "You've used this month's analyses.",
  AI_COACH_USER_SPEND_CAP: "Analysis has reached your account's monthly limit.",
  AI_COACH_CAPACITY_UNAVAILABLE: "Analysis is temporarily unavailable.",
  CONSENT_REQUIRED: "Consent is required to upload and analyze a clip.",
  CONSENT_VERSION_MISMATCH: "The consent notice changed. Read it again and choose.",
  IDEMPOTENCY_IN_PROGRESS: "Your earlier request is still being processed. Try again shortly.",
  IDEMPOTENCY_CONFLICT: "We couldn't confirm your earlier request. Delete the clip or choose it again.",
  NETWORK_ERROR: "You're offline. Check your connection and try again.",
  UNAUTHENTICATED: "Sign in again to continue.",
};

function failureCopy(job: ClipJob) {
  if (job.failureCode === "CONSENT_REVOKED") return "Consent was withdrawn.";
  if (job.failureCode === "DEADLINE_EXCEEDED") return "Analysis took too long.";
  return "We couldn't analyze this clip.";
}

type Attempt = { uploadKey: string; jobKey: string; upload?: ClipUpload };
type Action = "withdraw" | "deleteClip" | "deleteJob";
const actions = {
  withdraw: {
    title: "Withdraw consent?", confirm: "Withdraw consent", busy: "Withdrawing consent…", done: "Consent withdrawn.",
    body: "This stops new uploads, analysis, retries, playback and results, including work in progress. It doesn't delete your clips. Use Delete clip to remove one.",
    failed: "We couldn't withdraw your consent. Try again.",
  },
  deleteClip: {
    title: "Delete this clip?", confirm: "Delete clip", busy: "Deleting clip…", done: "Clip deleted.",
    body: "This removes the clip and its analysis and feedback.", failed: "We couldn't delete this clip.",
  },
  deleteJob: {
    title: "Delete this analysis?", confirm: "Delete analysis", busy: "Deleting analysis…", done: "Analysis deleted.",
    body: "This removes the analysis and feedback. It doesn't delete the source clip, and the same upload can't be analyzed again.",
    failed: "We couldn't delete this analysis. It hasn't been removed.",
  },
};

export function AiCoachScreen({ token, userId, isMinor, active = true, onSeePlans }: {
  token: string; userId: string; isMinor: boolean; active?: boolean; onSeePlans: () => void;
}) {
  const [policy] = useState(clipPolicy);
  const [consentNotice, setConsentNotice] = useState<ConsentNotice>();
  const [staleVersion, setStaleVersion] = useState<string>();
  const [noticeUnavailable, setNoticeUnavailable] = useState(false);
  const [noticeRevision, setNoticeRevision] = useState(0);
  const [record, setRecord] = useState<ClipRecord>();
  const [checks, setChecks] = useState({ video: false, health: false });
  const [consented, setConsentState] = useState(false);
  // Read at the upload boundary, where a revocation must be seen before the next render.
  const consentNow = useRef(false);
  const setConsented = useCallback((value: boolean) => {
    consentNow.current = value;
    setConsentState(value);
  }, []);
  const [clip, setClip] = useState<PickedClip>();
  const [clipError, setClipError] = useState<string>();
  const [work, setWork] = useState<"consent" | "preparing" | "uploading" | "starting">();
  const [progress, setProgress] = useState<number>();
  const [notice, setNotice] = useState<{ code: string; message: string }>();
  const [announcement, setAnnouncement] = useState<string>();
  const [restricted, setRestricted] = useState<string>();
  const [locked, setLocked] = useState(false);
  const [job, setJob] = useState<ClipJob>();
  const [pollError, setPollError] = useState<{ code?: string; retryAt?: number }>();
  const [pollRevision, setPollRevision] = useState(0);
  const [feedback, setFeedback] = useState(false);
  const [withdrawn, setWithdrawn] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [action, setAction] = useState<Action>();
  const [actionTarget, setActionTarget] = useState<OwnedClip>();
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const attempt = useRef<Attempt>(undefined);
  const transfer = useRef<{ cancel: () => void }>(undefined);
  const runs = useRef(0);
  const privacyHeading = useRef<ViewType>(null);
  const actionOpener = useRef<RefObject<ViewType | null>>(null);
  const returnFocus = useRef({ get current() { return actionOpener.current?.current ?? privacyHeading.current; } });
  const consentKey = useRef<string>(undefined);
  const actionKeys = useRef<Record<string, string>>({});
  const history = useRef<OwnedClip[]>([]);
  const names = useRef<Record<string, string>>({});
  const latestRecord = useRef<ClipRecord>({});
  const foreground = useForeground();
  const submitWaiting = useCooldown(record?.retryAt);
  const pollWaiting = useCooldown(pollError?.retryAt);

  const remember = useCallback((next: ClipRecord) => {
    const updated = { ...next, history: history.current, names: names.current };
    latestRecord.current = updated;
    setRecord(updated);
    return writeClipRecord(userId, updated);
  }, [userId]);

  useEffect(() => {
    let mounted = true;
    void readClipRecord(userId).then((stored) => {
      if (!mounted) return;
      history.current = stored.history ?? [];
      names.current = stored.names ?? {};
      latestRecord.current = stored;
      setRecord(stored);
    });
    return () => {
      mounted = false;
      transfer.current?.cancel();
    };
  }, [userId]);

  const jobId = record?.jobId;
  const terminal = job?.id === jobId && job !== undefined && job.status !== "queued" && job.status !== "running";
  const watching = !!jobId && !terminal && active && foreground && !restricted && !isMinor;
  useEffect(() => {
    if (!watching || !jobId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const next = await getClipJob(token, jobId!);
        if (!live) return;
        setJob(next);
        setPollError(undefined);
        if (next.status === "queued" || next.status === "running") timer = setTimeout(check, pollMs);
      } catch (cause) {
        if (!live) return;
        if (clipRestriction(errorCode(cause))) setRestricted(errorCode(cause));
        setPollError({ code: errorCode(cause), retryAt: retryTime(cause) });
      }
    }
    void check();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [watching, jobId, token, pollRevision]);

  const blocked = isMinor || !!restricted;
  const currentJob = job && job.id === jobId ? job : undefined;
  const missingJob = pollError?.code === "AI_COACH_JOB_NOT_FOUND";
  const choosing = !jobId || replacing;
  const showConsent = !!(record && policy && choosing && !blocked && !feedback && !consented && !locked);

  useEffect(() => {
    if (!active || !showConsent || consentNotice) return;
    let current = true;
    void fetchConsentNotice(staleVersion).then((updated) => {
      if (!current) return;
      setConsentNotice(updated);
      setNoticeUnavailable(!updated);
    });
    return () => { current = false; };
  }, [active, showConsent, consentNotice, staleVersion, noticeRevision]);

  function clipLabel(uploadId: string) {
    const name = record?.names?.[uploadId];
    return `${name ? `${name}, ` : ""}ID ${uploadId.slice(-6)}`;
  }

  function archiveClip() {
    const { uploadId, jobId } = latestRecord.current;
    if (uploadId) {
      history.current = [{ uploadId, jobId }, ...history.current.filter((item) => item.uploadId !== uploadId)];
    }
  }

  function refuse(cause: unknown) {
    const code = errorCode(cause) ?? "UPLOAD_FAILED";
    if (clipRestriction(code)) {
      setRestricted(code);
      return;
    }
    if (code === "ENTITLEMENT_REQUIRED") {
      setLocked(true);
      return;
    }
    if (code === "CONSENT_REQUIRED" || code === "CONSENT_VERSION_MISMATCH") {
      setConsented(false);
      setChecks({ video: false, health: false });
      consentKey.current = undefined;
      // Revocation fences earlier upload grants, so a retry after regranting needs new keys.
      if (attempt.current) attempt.current = { uploadKey: bookingKey(), jobKey: bookingKey() };
    }
    if (code === "CONSENT_VERSION_MISMATCH") {
      setStaleVersion(consentNotice?.version);
      setConsentNotice(undefined);
      setNoticeUnavailable(false);
    }
    setNotice({ code, message: (refusals[code] ?? "We couldn't finish. Check your connection and try again.") + supportText(cause) });
  }

  async function grant() {
    if (!policy || !consentNotice || !checks.video || !checks.health || work) return;
    setWork("consent");
    setNotice(undefined);
    try {
      consentKey.current ??= bookingKey();
      await grantAiCoachConsent(token, consentNotice.version, consentKey.current);
      consentKey.current = undefined;
      setConsented(true);
      setWithdrawn(false);
      setChecks({ video: false, health: false });
      setAnnouncement("Consent saved.");
    } catch (cause) {
      refuse(cause);
    } finally {
      setWork(undefined);
    }
  }

  async function choose() {
    if (!policy || work) return;
    let picked: PickedClip | undefined;
    try {
      picked = await pickClip(policy.contentTypes, policy.maxBytes);
      if (!picked) return;
      attempt.current = { uploadKey: bookingKey(), jobKey: bookingKey() };
      // Checked before the clip is shown as selected, so it can't be submitted unchecked.
      const invalid = !await clipAllowed(picked, policy);
      if (invalid) void picked.discard?.();
      setClip(picked);
      setNotice(undefined);
      setAnnouncement(undefined);
      setClipError(invalid ? refusals.CLIP_INVALID : undefined);
      if (record?.jobKey) remember({ uploadId: record.uploadId });
      if (record?.jobId && !invalid) {
        archiveClip();
        remember({});
        setJob(undefined);
        setPollError(undefined);
      }
      if (!invalid) setReplacing(false);
    } catch {
      // The pick may already have replaced the last clip's cached copy.
      setClip(undefined);
      void picked?.discard?.();
      setClipError("We couldn't open that file. Choose another clip.");
    }
  }

  async function admit(uploadId: string, jobKey: string) {
    setWork("starting");
    try {
      // Saved first so that a restart can replay an admission the server already accepted.
      await remember({ uploadId, jobKey });
      const accepted = await createClipJob(token, uploadId, jobKey);
      attempt.current = undefined;
      setClip(undefined);
      setJob(undefined);
      setPollError(undefined);
      setFeedback(false);
      setReplacing(false);
      remember({ uploadId, jobId: accepted.jobId });
    } catch (cause) {
      const code = errorCode(cause);
      if (code === "CLIP_UPLOAD_EXPIRED" || code === "CLIP_INVALID" || code === "CLIP_UPLOAD_NOT_FOUND" || code === "CLIP_UPLOAD_CONSUMED") {
        if (code === "CLIP_UPLOAD_EXPIRED") attempt.current = { uploadKey: bookingKey(), jobKey: bookingKey() };
        else {
          attempt.current = undefined;
          setClip(undefined);
        }
        remember({ uploadId });
      } else if (code === "CLIP_UPLOAD_INCOMPLETE" || code === "CONSENT_REQUIRED") {
        remember({ uploadId });
      } else {
        remember({ uploadId, jobKey, retryAt: retryTime(cause), refusal: code });
      }
      refuse(cause);
    }
  }

  async function submit() {
    if (work || submitWaiting) return;
    setNotice(undefined);
    if (!consentNow.current) {
      refuse(new ApiError(403, "CONSENT_REQUIRED", "Consent required."));
      return;
    }
    if (record?.uploadId && record.jobKey) {
      await admit(record.uploadId, record.jobKey);
      setWork(undefined);
      return;
    }
    const current = attempt.current;
    if (!clip || !current || clipError) return;
    const run = ++runs.current;
    const canceled = () => runs.current !== run || !consentNow.current;
    try {
      if (current.upload && Date.parse(current.upload.expiresAt) <= Date.now()) {
        current.upload = undefined;
        current.uploadKey = bookingKey();
        current.jobKey = bookingKey();
      }
      setWork("preparing");
      current.upload ??= await createClipUpload(token, { contentType: clip.type, sizeBytes: clip.size }, current.uploadKey);
      // Kept short because the record shares SecureStore's small value size.
      names.current = { ...names.current, [current.upload.id]: clip.name.slice(0, 40) };
      if (canceled()) {
        if (latestRecord.current.uploadId !== current.upload.id
          && !history.current.some((item) => item.uploadId === current.upload!.id)) {
          history.current = [{ uploadId: current.upload.id }, ...history.current];
          remember(latestRecord.current);
        }
        return;
      }
      if (latestRecord.current.uploadId !== current.upload.id) archiveClip();
      history.current = history.current.filter((item) => item.uploadId !== current.upload!.id);
      remember({ uploadId: current.upload.id });
      setProgress(undefined);
      setWork("uploading");
      const sending = putClip(current.upload, clip, setProgress);
      transfer.current = sending;
      await sending.done;
      transfer.current = undefined;
      if (canceled()) return;
      await admit(current.upload.id, current.jobKey);
    } catch (cause) {
      if (canceled()) return;
      transfer.current = undefined;
      if (current.upload && Date.parse(current.upload.expiresAt) <= Date.now()) {
        current.upload = undefined;
        current.uploadKey = bookingKey();
        setNotice({ code: "CLIP_UPLOAD_EXPIRED", message: `${refusals.CLIP_UPLOAD_EXPIRED} Try again to get a new one.` });
      } else if (current.upload) {
        setNotice({ code: "TRANSFER_FAILED", message: "The upload didn't finish. Your clip is still selected. Try again." });
      } else {
        refuse(cause);
      }
    } finally {
      if (runs.current === run) {
        setWork(undefined);
        setProgress(undefined);
      }
    }
  }

  function stopTransfer() {
    runs.current++;
    transfer.current?.cancel();
    transfer.current = undefined;
    setWork(undefined);
    setProgress(undefined);
  }

  function cancelUpload() {
    stopTransfer();
    setAnnouncement("Upload canceled. This doesn't delete the clip.");
  }

  function openAction(opener: RefObject<ViewType | null>, next: Action, target?: OwnedClip) {
    setActionError(undefined);
    setActionTarget(target);
    actionOpener.current = opener;
    if (Platform.OS === "web") opener.current?.focus();
    setAction(next);
  }

  async function runAction() {
    if (!action || actionBusy) return;
    const kind = action;
    const actionId = `${kind}:${kind === "deleteClip" ? actionTarget?.uploadId ?? "" : actionTarget?.jobId ?? ""}`;
    const key = actionKeys.current[actionId] ??= bookingKey();
    setActionBusy(true);
    setActionError(undefined);
    try {
      if (kind === "withdraw") {
        await revokeAiCoachConsent(token, key);
        if (work === "preparing" || work === "uploading") stopTransfer();
        attempt.current = undefined;
        setClip(undefined);
        setNotice(undefined);
        setConsented(false);
        setChecks({ video: false, health: false });
        consentKey.current = undefined;
        setFeedback(false);
        setWithdrawn(true);
        if (record?.jobKey) remember({ uploadId: record.uploadId });
        setPollRevision((value) => value + 1);
      } else if (kind === "deleteClip") {
        await deleteClip(token, actionTarget!.uploadId, key);
        delete names.current[actionTarget!.uploadId];
        if (actionTarget!.uploadId === record?.uploadId) {
          attempt.current = undefined;
          setClip(undefined);
          setJob(undefined);
          setPollError(undefined);
          setFeedback(false);
          setNotice(undefined);
          remember({});
        } else {
          history.current = history.current.filter((item) => item.uploadId !== actionTarget!.uploadId);
          remember(latestRecord.current);
        }
      } else if (actionTarget?.jobId) {
        await deleteClipJob(token, actionTarget.jobId, key);
        if (actionTarget.jobId === record?.jobId) {
          setJob(undefined);
          setPollError(undefined);
          setFeedback(false);
          remember({ uploadId: record.uploadId });
        } else {
          history.current = history.current.map((item) => item.uploadId === actionTarget.uploadId ? { uploadId: item.uploadId } : item);
          remember(latestRecord.current);
        }
      }
      delete actionKeys.current[actionId];
      setAnnouncement(actions[kind].done);
      setAction(undefined);
    } catch (cause) {
      setActionError(actions[kind].failed + supportText(cause));
    } finally {
      setActionBusy(false);
    }
  }

  function startOver() {
    setNotice(undefined);
    setClipError(undefined);
    setReplacing(true);
  }

  const closeFeedback = useCallback(() => setFeedback(false), []);
  const recheckJob = useCallback(() => {
    setFeedback(false);
    setJob(undefined);
    setPollError(undefined);
    setPollRevision((value) => value + 1);
  }, []);
  const restrict = useCallback((code: string) => {
    setFeedback(false);
    setRestricted(code);
  }, []);
  const loseConsent = useCallback(() => {
    if (transfer.current) stopTransfer();
    setFeedback(false);
    setConsented(false);
    setWithdrawn(true);
  }, []);

  const awaitingStart = !!record?.uploadId && !!record.jobKey;
  const busyText = work === "preparing" ? "Preparing upload…" : work === "uploading" ? "Uploading clip…"
    : work === "starting" ? "Starting analysis…" : work === "consent" ? "Saving consent…" : undefined;
  const statusText = !jobId || pollError ? undefined : !currentJob ? "Checking analysis status…"
    : currentJob.status === "queued" ? "Waiting to analyze" : currentJob.status === "running" ? "Analyzing your clip"
      : currentJob.status === "succeeded" ? "Analysis ready" : failureCopy(currentJob);

  return (
    <View style={{ gap: spacing.lg }}>
      <RouteHeading key={feedback ? "feedback" : choosing ? "upload" : "job"}>
        {feedback ? "Clip feedback" : choosing ? "Analyze a clip" : "Clip analysis"}
      </RouteHeading>
      <Status message={announcement} />
      {blocked ? <Alert variant="info">{clipRestriction(restricted ?? "MINOR_AI_COACH_RESTRICTED")}</Alert> : feedback && jobId ? (
        <ClipFeedbackView token={token} jobId={jobId} active={active} onBack={closeFeedback} onCheckStatus={recheckJob}
          onConsentLost={loseConsent} onRestricted={restrict} />
      ) : !record ? <Text>Loading AI Coach…</Text> : choosing && (
        <>
          {showConsent && (
            <Card>
              <View style={{ gap: spacing.sm }}>
                <Text variant="heading">Consent</Text>
                {!consentNotice ? noticeUnavailable ? <Failure message="The approved consent notice isn't available yet. Try again later.">
                  <Button variant="secondary" onPress={() => {
                    setNoticeUnavailable(false);
                    setNoticeRevision((value) => value + 1);
                  }}>Reload consent notice</Button>
                </Failure> : <Status message="Loading consent notice…" /> : <>
                <Text>{consentNotice.text}</Text>
                <Text variant="caption">Notice version {consentNotice.version}</Text>
                <Checkbox label="I consent to video processing" checked={checks.video} disabled={!!work}
                  onChange={(video) => setChecks((current) => ({ ...current, video }))} />
                <Checkbox label="I consent to health data processing" checked={checks.health} disabled={!!work}
                  onChange={(health) => setChecks((current) => ({ ...current, health }))} />
                <Button loading={work === "consent"} disabled={!checks.video || !checks.health} onPress={() => { void grant(); }}>
                  {work === "consent" ? "Saving consent…" : "Give consent"}
                </Button>
                </>}
              </View>
            </Card>
          )}
          {!record.uploadId && !jobId && <View style={{ backgroundColor: hudColors.bg, borderRadius: radii.card, borderWidth: 1,
            borderColor: hudColors.line, padding: spacing.xl }}>
            <ThemeProvider mode="dark">
              <View style={{ gap: spacing.sm }}>
                <Text variant="heading">Analyze your swing</Text>
                <Text>Upload a clip to see your motion and feedback.</Text>
              </View>
            </ThemeProvider>
          </View>}
          <Card>
            <View style={{ gap: spacing.sm }}>
              {locked ? <>
                <Badge variant="accent">Plan required</Badge>
                <Text>A plan with AI Coach unlocks clip upload and analysis. You can still delete your clips.</Text>
                <Button variant="secondary" onPress={onSeePlans}>View current plan</Button>
              </> : !policy ? <Text>Clip uploads aren't available yet. Upload limits haven't been configured.</Text> : <>
                <Text>{clipLimits(policy)}</Text>
                {clip ? <Text>Selected: {clip.name} ({clipSize(clip.size)})</Text>
                  : awaitingStart ? <Text>Your clip uploaded. Check whether analysis started before uploading again.</Text>
                    : <Text>No clip chosen. Choose a clip to start.</Text>}
                <Button variant="secondary" disabled={!!work || !consented} onPress={() => { void choose(); }}>
                  {clip ? "Choose another clip" : "Choose a clip"}
                </Button>
                {!consented && <Text variant="caption">Give consent first.</Text>}
                <Failure message={clipError} />
                <Status message={busyText === "Saving consent…" ? undefined : busyText} />
                {work === "uploading" && progress !== undefined && <Progress label="Upload progress" fraction={progress} />}
                <Failure message={notice?.message} />
                {submitWaiting && record.retryAt && <Text>You can try again after {clockTime(record.retryAt)}.</Text>}
                {!submitWaiting && !notice && record.refusal && refusals[record.refusal] && <Failure message={refusals[record.refusal]} />}
                {(awaitingStart || (clip && !clipError)) && (!work || work === "starting") && (
                  <Button loading={work === "starting"} disabled={submitWaiting || !consented} onPress={() => { void submit(); }}>
                    {work === "starting" ? "Starting analysis…" : awaitingStart ? "Start analysis" : notice ? "Try again" : "Upload clip"}
                  </Button>
                )}
                {(work === "preparing" || work === "uploading") && <Button variant="ghost" onPress={cancelUpload}>Cancel upload</Button>}
              </>}
            </View>
          </Card>
        </>
      )}
      {!blocked && !feedback && jobId && (
        <Card>
          <View style={{ gap: spacing.sm }}>
              <Status message={statusText} />
              {pollError && <Failure message={missingJob ? "This analysis is unavailable."
                : "We couldn't check your analysis. Don't upload again."} />}
              {!foreground && !terminal && <Text>Status checks are paused while you're offline or away.</Text>}
              {!terminal && currentJob && <Text variant="caption">Expected by {clockTime(Date.parse(currentJob.deadlineAt))}.</Text>}
              {!terminal && !missingJob && <Button variant="secondary" disabled={pollWaiting}
                onPress={() => { setPollError(undefined); setPollRevision((value) => value + 1); }}>Check status</Button>}
              {pollWaiting && pollError?.retryAt && <Text>You can check again after {clockTime(pollError.retryAt)}.</Text>}
              {currentJob?.status === "succeeded" && (withdrawn
                ? <Text>Feedback isn't available without your consent.</Text>
                : <Button variant={replacing ? "secondary" : "primary"} onPress={() => { setAnnouncement(undefined); setFeedback(true); }}>View feedback</Button>)}
              {(terminal || missingJob) && !replacing && <Button variant="secondary" onPress={startOver}>Analyze another clip</Button>}
          </View>
        </Card>
      )}
      {record && (
        <Card>
          <View style={{ gap: spacing.sm }}>
            <View ref={privacyHeading} accessible {...(Platform.OS === "web" ? { tabIndex: -1 } : {})}>
              <Text variant="heading">Privacy</Text>
            </View>
            <Text>Withdrawing consent doesn't delete your media. Delete a clip separately.</Text>
            <ConfirmTrigger onPress={(opener) => openAction(opener, "withdraw")}>Withdraw consent</ConfirmTrigger>
            {record.uploadId && <Text variant="label">Latest clip: {clipLabel(record.uploadId)}</Text>}
            {record.uploadId && <ConfirmTrigger disabled={!!work}
              onPress={(opener) => openAction(opener, "deleteClip", { uploadId: record.uploadId!, jobId })}>Delete clip</ConfirmTrigger>}
            {record.uploadId && jobId && !missingJob && <ConfirmTrigger
              onPress={(opener) => openAction(opener, "deleteJob", { uploadId: record.uploadId!, jobId })}>Delete analysis</ConfirmTrigger>}
            {record.history?.map((item, index) => <View key={item.uploadId} style={{ gap: spacing.sm }}>
              <Text variant="label">Earlier clip {index + 1}: {clipLabel(item.uploadId)}</Text>
              <ConfirmTrigger disabled={!!work} accessibilityLabel={`Delete clip (earlier clip ${index + 1}, ${clipLabel(item.uploadId)})`}
                onPress={(opener) => openAction(opener, "deleteClip", item)}>Delete clip</ConfirmTrigger>
              {item.jobId && <ConfirmTrigger disabled={!!work} accessibilityLabel={`Delete analysis (earlier clip ${index + 1}, ${clipLabel(item.uploadId)})`}
                onPress={(opener) => openAction(opener, "deleteJob", item)}>Delete analysis</ConfirmTrigger>}
            </View>)}
          </View>
        </Card>
      )}
      <Confirm open={!!action} title={actions[action ?? "withdraw"].title} body={actions[action ?? "withdraw"].body
        + (action && action !== "withdraw" && actionTarget ? ` Clip: ${clipLabel(actionTarget.uploadId)}.` : "")}
        confirm={actions[action ?? "withdraw"].confirm} busyLabel={actions[action ?? "withdraw"].busy} busy={actionBusy}
        error={actionError} returnFocusRef={returnFocus.current} onConfirm={() => { void runAction(); }} onClose={() => setAction(undefined)} />
    </View>
  );
}
