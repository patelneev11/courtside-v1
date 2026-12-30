"use client";

import { Button, Text } from "@courtside/ui/web";
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import { maxFrameAngles, type ClipFeedback, type ClipHudFrame, type ClipLandmarkName, type ClipPlayback,
  type ClipPoseFrame, type ClipStrokePhase, type CvClipHud } from "@/lib/ai-coach";
import { api } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { Feedback, Panel, StepTitle, useResource } from "./Phase2";

const phaseName: Record<ClipStrokePhase["phase"], string> = {
  unit_turn: "Unit turn", trophy: "Trophy", contact: "Contact", follow_through: "Follow-through",
};
const metricName = (joint: string) => joint.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ");
const measurement = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const timestamp = (ms: number) => `${(ms / 1_000).toFixed(2)} s`;

function atTime<T>(items: T[], offset: number, time: (item: T) => number) {
  let min = 0, max = items.length;
  while (min < max) {
    const mid = Math.floor((min + max) / 2);
    if (time(items[mid]) <= offset) min = mid + 1;
    else max = mid;
  }
  return min - 1;
}

const racketHead = ({ points }: ClipHudFrame) => points.find(({ landmark }) => landmark === "racket_head");
const offsetOf = ({ offsetMs }: { offsetMs: number }) => offsetMs;
const poseTime = ({ timestampMs }: ClipPoseFrame) => timestampMs;
const reliableLandmark = ({ confidence }: { confidence: number }) => confidence >= 0.25;
const poseConnections: [ClipLandmarkName, ClipLandmarkName][] = [
  ["nose", "left_eye"], ["nose", "right_eye"], ["left_eye", "left_ear"], ["right_eye", "right_ear"],
  ["left_ear", "left_shoulder"], ["right_ear", "right_shoulder"], ["left_shoulder", "right_shoulder"],
  ["left_shoulder", "left_elbow"], ["right_shoulder", "right_elbow"],
  ["left_elbow", "left_wrist"], ["right_elbow", "right_wrist"],
  ["left_shoulder", "left_hip"], ["right_shoulder", "right_hip"], ["left_hip", "right_hip"],
  ["left_hip", "left_knee"], ["right_hip", "right_knee"], ["left_knee", "left_ankle"], ["right_knee", "right_ankle"],
];

function PoseSkeleton({ frame, dimensions: { width, height } }: {
  frame?: ClipPoseFrame; dimensions: CvClipHud["videoMetadata"];
}) {
  const points = new Map(frame?.landmarks.filter(reliableLandmark).map((point) => [point.name, point]));
  if (!points.size) return null;
  return <svg className="cs-clip-overlay cs-clip-pose" role="img" aria-label="Measured pose skeleton"
    viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
    {poseConnections.map(([from, to]) => {
      const a = points.get(from), b = points.get(to);
      return a && b && <line key={`${from}-${to}`} x1={a.x * width} y1={a.y * height}
        x2={b.x * width} y2={b.y * height} vectorEffect="non-scaling-stroke" />;
    })}
    {[...points.values()].map(({ name, x, y }) => <circle key={name} cx={x * width} cy={y * height}
      r={Math.min(width, height) / 120} vectorEffect="non-scaling-stroke" />)}
  </svg>;
}

const biomechanicsMetrics = [
  ["hipRotationDeg", "Hip rotation", "°"], ["shoulderRotationDeg", "Shoulder rotation", "°"],
  ["kneeBendDeg", "Knee bend", "°"], ["elbowExtensionDeg", "Elbow extension", "°"],
  ["contactPointHeightM", "Contact point height", " m"], ["tossOffsetM", "Toss offset", " m"],
  ["racketHeadSpeedMps", "Racket head speed", " m/s"],
] as const;

function Biomechanics({ metrics }: { metrics: CvClipHud["biomechanics"] }) {
  const chain = metrics.kineticChainTiming;
  return <section className="cs-clip-callouts" aria-label="Biomechanical measurements">
    <h4>Biomechanical measurements</h4>
    <dl className="cs-clip-biomechanics">
      {biomechanicsMetrics.map(([key, label, unit]) => {
        const metric = metrics[key];
        return <div key={key}><dt>{label}</dt><dd className="cs-metric">
          {metric.measurementStatus === "measured" && metric.value !== null
            ? `${measurement.format(metric.value)}${unit}` : "Not measured"}
        </dd></div>;
      })}
      <div><dt>Kinetic chain timing</dt><dd>
        {chain.measurementStatus === "measured" && chain.value ? <ol aria-label="Kinetic chain peaks">
          {chain.value.map(({ segment, timestampMs }, index) => <li key={index}>{segment} · {timestamp(timestampMs)}</li>)}
        </ol> : "Not measured"}
      </dd></div>
    </dl>
  </section>;
}

function ClipHud({ frame, trace }: { frame?: ClipHudFrame; trace: ClipHudFrame[] }) {
  const point = frame && racketHead(frame);
  const speed = frame?.racketHeadSpeedMps;
  return <>
    {(point || trace.length > 1) && <svg className="cs-clip-overlay" aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
      {trace.length > 1 && <polyline points={trace.map((sample) => {
        const mark = racketHead(sample)!;
        return `${mark.x * 100},${mark.y * 100}`;
      }).join(" ")} vectorEffect="non-scaling-stroke" />}
      {point && <circle cx={point.x * 100} cy={point.y * 100} r="0.9" />}
    </svg>}
    {frame && (frame.angles.length > 0 || speed != null) && <dl className="cs-clip-live" aria-label="Current frame measurements">
      {frame.angles.map(({ joint, degrees }, index) => <div key={index}><dt>{metricName(joint)}</dt><dd className="cs-metric">{measurement.format(degrees)}°</dd></div>)}
      {speed != null && <div><dt>Racket head speed</dt><dd className="cs-metric cs-metric-pop">{measurement.format(speed)} m/s</dd></div>}
    </dl>}
  </>;
}

function jointNames(frames: ClipHudFrame[]) {
  const names = new Set<string>();
  for (const { angles } of frames) {
    for (const { joint } of angles) {
      names.add(joint);
      if (names.size === maxFrameAngles) return [...names];
    }
  }
  return [...names];
}

function ClipMovement({ result, refreshPlayback, refreshing, refreshFailed, canRefresh }: {
  result: ClipFeedback; refreshPlayback: () => void; refreshing: boolean; refreshFailed: boolean; canRefresh: boolean;
}) {
  const { hud } = result;
  const { durationMs, frames, markers } = hud;
  const cv = hud.schemaVersion === "cv_v1" ? hud : undefined;
  const video = useRef<HTMLVideoElement>(null);
  const scrubber = useId();
  const [offset, setOffset] = useState(0);
  const [showHud, setShowHud] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [mediaReady, setMediaReady] = useState(false);
  const expiresAt = Date.parse(result.playbackExpiresAt);
  const [expired, setExpired] = useState(() => !(expiresAt > Date.now()));
  const [mediaError, setMediaError] = useState(false);
  const videoFailed = expired || mediaError;
  const poseIndex = cv ? atTime(cv.poseFrames, offset, poseTime) : -1;
  const timeline = cv?.poseFrames ?? frames;
  const timeOf = (item: ClipHudFrame | ClipPoseFrame) => "timestampMs" in item ? item.timestampMs : item.offsetMs;
  const previous = timeline[atTime(timeline, offset - 0.5, timeOf)];
  const next = timeline[atTime(timeline, offset + 0.5, timeOf) + 1];
  const frame = frames[atTime(frames, offset, offsetOf)];
  const joints = useMemo(() => jointNames(frames), [frames]);
  const groups = useMemo(() => markers.length ? markers.map((marker) => ({
    title: phaseName[marker.phase], offsetMs: marker.offsetMs, frame: frames.find(({ offsetMs }) => offsetMs === marker.offsetMs),
  })) : frames.length ? [{ title: "Movement", offsetMs: frames[0].offsetMs, frame: frames[0] }] : [], [frames, markers]);
  const phases = useMemo(() => cv ? cv.strokePhases.map(({ phase, timestampMs }) => ({ phase, offsetMs: timestampMs })) : markers, [cv, markers]);
  const activePhase = atTime(phases, offset, offsetOf);
  const starts = useMemo(() => phases.filter(({ phase }) => phase === "unit_turn"), [phases]);
  const hasTrace = useMemo(() => frames.some(racketHead), [frames]);
  const hasPose = useMemo(() => cv?.poseFrames.some(({ landmarks }) => landmarks.some(reliableLandmark)), [cv]);
  const inRange = frame && offset >= frames[0].offsetMs && offset <= frames[frames.length - 1].offsetMs;
  const trace: ClipHudFrame[] = [];
  if (showHud && frame) {
    const traceOffset = Math.min(offset, frames[frames.length - 1].offsetMs);
    let start = 0;
    for (const marker of starts) {
      if (marker.offsetMs > traceOffset) break;
      start = marker.offsetMs;
    }
    for (const sample of frames) {
      if (sample.offsetMs > traceOffset) break;
      if (sample.offsetMs < start) continue;
      if (racketHead(sample)) trace.push(sample);
      else trace.length = 0;
    }
  }

  useEffect(() => {
    if (expired) return;
    let timer: ReturnType<typeof setTimeout>;
    function checkExpiry() {
      clearTimeout(timer);
      const remaining = expiresAt - Date.now();
      if (remaining > 0) {
        timer = setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
        return;
      }
      const player = video.current;
      if (player) {
        player.pause();
        player.removeAttribute("src");
        player.load();
      }
      setExpired(true);
    }
    checkExpiry();
    document.addEventListener("visibilitychange", checkExpiry);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", checkExpiry);
    };
  }, [expiresAt, expired]);

  useEffect(() => {
    const player = video.current;
    if (!playing || !player) return;
    if (!player.requestVideoFrameCallback) {
      let request: number;
      const sync = () => {
        setOffset(player.currentTime * 1_000);
        request = requestAnimationFrame(sync);
      };
      request = requestAnimationFrame(sync);
      return () => cancelAnimationFrame(request);
    }
    let request: number;
    const sync: VideoFrameRequestCallback = (_, { mediaTime }) => {
      setOffset((cv ? player.currentTime : mediaTime) * 1_000);
      request = player.requestVideoFrameCallback(sync);
    };
    request = player.requestVideoFrameCallback(sync);
    return () => player.cancelVideoFrameCallback(request);
  }, [cv, playing, videoFailed]);

  function seek(ms: number) {
    const player = video.current;
    if (!player) return;
    player.pause();
    const clamped = Math.max(0, Math.min(durationMs, ms, Number.isFinite(player.duration) ? player.duration * 1_000 : durationMs));
    player.currentTime = clamped / 1_000;
    setOffset(clamped);
  }

  function togglePlay() {
    const player = video.current;
    if (!player) return;
    if (playing) player.pause();
    else void player.play().catch(() => setMediaError(true));
  }

  return <section className="cs-jarvis cs-stack" aria-label="Motion analysis">
    <div className="cs-jarvis-heading">
      <h3>Clip and movement</h3>
      {(cv || !!frames.length) && <button className="cs-jarvis-toggle" type="button" aria-pressed={showHud}
        onClick={() => setShowHud(!showHud)}>Biomechanical HUD</button>}
    </div>
    {videoFailed ? <>
      <Feedback error={refreshFailed ? "We couldn't refresh playback. Try again." :
        expired ? "Clip playback expired." : "We couldn't play your clip."} />
      {canRefresh && <div><Button variant="secondary" loading={refreshing} onPress={refreshPlayback}>Refresh playback</Button></div>}
    </> : <>
      <div className="cs-jarvis-layout" data-telemetry={!!cv && showHud}>
      <div className="cs-clip-stage">
        <video ref={video} src={result.playbackUrl} crossOrigin="anonymous" preload="metadata" playsInline aria-label="Analyzed clip"
          onLoadedMetadata={() => setMediaReady(true)}
          onTimeUpdate={({ currentTarget }) => {
            if (currentTarget.paused || !currentTarget.requestVideoFrameCallback) setOffset(currentTarget.currentTime * 1_000);
          }}
          onSeeked={({ currentTarget }) => setOffset(currentTarget.currentTime * 1_000)}
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
          onError={() => setMediaError(true)} />
        {showHud && mediaReady && <>
          {cv && <PoseSkeleton frame={cv.poseFrames[poseIndex]} dimensions={cv.videoMetadata} />}
          <ClipHud trace={trace} frame={inRange ? frame : undefined} />
        </>}
      </div>
      {cv && showHud && <Biomechanics metrics={cv.biomechanics} />}
      </div>
      <div className="cs-field">
        <label htmlFor={scrubber}>Clip position</label>
        <input id={scrubber} className="cs-clip-scrubber" type="range" min={0} max={durationMs} step={1} value={Math.round(Math.min(offset, durationMs))}
          disabled={!mediaReady} aria-valuetext={timestamp(offset)} onChange={(event) => seek(event.target.valueAsNumber)} />
      </div>
      <div className="cs-row cs-cta">
        <Button variant="secondary" disabled={!mediaReady} onPress={togglePlay}>{playing ? "Pause clip" : "Play clip"}</Button>
        <Button variant="secondary" disabled={!mediaReady || !previous} onPress={() => previous && seek(timeOf(previous))}>Previous frame</Button>
        <Button variant="secondary" disabled={!mediaReady || !next} onPress={() => next && seek(timeOf(next))}>Next frame</Button>
      </div>
      {showHud && <Text>{hasTrace
        ? cv ? "The trace shows tracked racket-head positions." : "The trace shows tracked racket-head positions. Body pose isn’t available."
        : "No racket-head trace is available for this clip."}</Text>}
      {showHud && cv && !hasPose && <Text>No reliable body pose was measured for this clip.</Text>}
      {!!phases.length && <div className="cs-tabs cs-clip-phases" role="group" aria-label="Stroke phases">
        {phases.map((marker, index) => <button type="button" disabled={!mediaReady} key={`${marker.phase}-${index}`}
          aria-current={mediaReady && index === activePhase ? "step" : undefined}
          aria-label={`${phaseName[marker.phase]}, ${timestamp(marker.offsetMs)}`} onClick={() => seek(marker.offsetMs)}>{phaseName[marker.phase]}</button>)}
      </div>}
    </>}
    {videoFailed && cv && showHud && <Biomechanics metrics={cv.biomechanics} />}
    {!cv && (groups.length ? <ul className="cs-list cs-stack" aria-label="Movement callouts">
      {groups.map((group, index) => <li key={index} className="cs-clip-callouts">
        <h4>{group.title} · {timestamp(group.offsetMs)}</h4>
        <dl>
          {joints.length ? joints.map((joint) => {
            const degrees = group.frame?.angles.find((angle) => angle.joint === joint)?.degrees;
            return <div key={joint}><dt>{metricName(joint)}</dt><dd>{degrees == null ? "Not measured" : <span className="cs-metric">{measurement.format(degrees)}°</span>}</dd></div>;
          }) : <div><dt>Joint angles</dt><dd>Not measured</dd></div>}
          <div><dt>Racket head speed</dt><dd>{group.frame?.racketHeadSpeedMps == null ? "Not measured" :
            <span className="cs-metric">{measurement.format(group.frame.racketHeadSpeedMps)} m/s</span>}</dd></div>
        </dl>
      </li>)}
    </ul> : <Text>No movement details for this clip.</Text>)}
  </section>;
}

export function AiCoachFeedback({ jobId, uploadId, onBack, onDenied }: {
  jobId: string; uploadId?: string; onBack: () => void; onDenied: (code: string) => void;
}) {
  const resource = useResource(() => api.getAiCoachClipFeedback(jobId), jobId);
  const [fresh, setFresh] = useState<ClipPlayback>();
  const [denial, setDenial] = useState<AuthError>();
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [playbackRevision, setPlaybackRevision] = useState(0);
  const result = denial ? undefined : resource.data;
  const error = denial ?? resource.error;
  const code = error instanceof AuthError ? error.code : undefined;
  const consentMissing = code === "CONSENT_REQUIRED";
  const ageRestricted = code === "AGE_INELIGIBLE" || code === "MINOR_AI_COACH_RESTRICTED";
  const unavailable = code === "AI_COACH_FEEDBACK_UNAVAILABLE";
  const missingJob = code === "AI_COACH_JOB_NOT_FOUND";
  const deny = useEffectEvent(onDenied);
  useEffect(() => {
    if (code && (ageRestricted || unavailable)) deny(code);
  }, [code, ageRestricted, unavailable]);

  async function refreshPlayback() {
    if (refreshing || !uploadId) return;
    setRefreshing(true);
    setRefreshFailed(false);
    try {
      setFresh(await api.renewAiCoachClipPlayback(uploadId));
      setPlaybackRevision((revision) => revision + 1);
    } catch (failure) {
      if (failure instanceof AuthError && ([401, 403, 409].includes(failure.status ?? 0) ||
        (failure.status === 404 && failure.code !== "NOT_FOUND"))) {
        setFresh(undefined);
        setDenial(failure);
      } else setRefreshFailed(true);
    } finally { setRefreshing(false); }
  }
  return <section className="cs-stack">
    <StepTitle>Clip feedback</StepTitle>
    <div><Button variant="secondary" onPress={onBack}>Back to clip analysis</Button></div>
    {result ? <>
      <ClipMovement key={playbackRevision} result={fresh
        ? { ...result, playbackUrl: fresh.playbackUrl, playbackExpiresAt: fresh.expiresAt } : result} canRefresh={!!uploadId}
        refreshPlayback={refreshPlayback} refreshing={refreshing} refreshFailed={refreshFailed} />
      <Panel>
        <Text variant="subheading">Key takeaways</Text>
        <Text>Coaching guidance</Text>
        <ul className="cs-clip-takeaways">{result.summary.split(/\n+/).map((item) => item.trim()).filter(Boolean).map((item, index) => <li key={index}>{item}</li>)}</ul>
      </Panel>
      <Panel>
        <Text variant="subheading">Drill recommendations</Text>
        {result.recommendations.length ? <ul className="cs-clip-takeaways">{result.recommendations.map((item, index) => <li key={index}>{item}</li>)}</ul> : <Text>No recommendations for this clip.</Text>}
      </Panel>
    </> : <Panel>
      <Feedback loading={resource.loading ? "Loading feedback…" : undefined}
        error={consentMissing ? "Feedback is no longer available without consent for this clip." : missingJob ? "This analysis is unavailable." :
          error && !ageRestricted && !unavailable ? navigator.onLine ? "We couldn't load your feedback." : "You're offline. Check your connection and try again." : undefined} />
      {resource.loading && <div className="cs-clip-skeleton" aria-hidden="true"><span /><span /></div>}
      {!!error && !denial && !consentMissing && !ageRestricted && !missingJob && !unavailable && <div><Button variant="secondary" onPress={resource.retry}>Try again</Button></div>}
    </Panel>}
  </section>;
}
