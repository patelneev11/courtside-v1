"use client";

import { Button, Text } from "@courtside/ui/web";
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import { api, type ClipFeedback, type ClipHudFrame, type ClipStrokeMarker } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { Feedback, Panel, StepTitle, useResource } from "./Phase2";

const phaseName: Record<ClipStrokeMarker["phase"], string> = {
  unit_turn: "Unit turn", contact: "Contact", follow_through: "Follow-through",
};
const metricName = (joint: string) => joint.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ");
const measurement = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const timestamp = (ms: number) => `${(ms / 1_000).toFixed(2)} s`;

function frameAt(frames: ClipHudFrame[], offset: number) {
  let min = 0, max = frames.length;
  while (min < max) {
    const mid = Math.floor((min + max) / 2);
    if (frames[mid].offsetMs <= offset) min = mid + 1;
    else max = mid;
  }
  return frames[min - 1];
}

const racketHead = ({ points }: ClipHudFrame) => points.find(({ landmark }) => landmark === "racket_head");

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
      {frame.angles.map(({ joint, degrees }) => <div key={joint}><dt>{metricName(joint)}</dt><dd className="cs-metric">{measurement.format(degrees)}°</dd></div>)}
      {speed != null && <div><dt>Racket head speed</dt><dd className="cs-metric cs-metric-pop">{measurement.format(speed)} m/s</dd></div>}
    </dl>}
  </>;
}

function ClipMovement({ result, refreshPlayback, refreshing, refreshFailed }: {
  result: ClipFeedback; refreshPlayback: () => void; refreshing: boolean; refreshFailed: boolean;
}) {
  const { hud: { durationMs, frames, markers } } = result;
  const video = useRef<HTMLVideoElement>(null);
  const scrubber = useId();
  const [offset, setOffset] = useState(0);
  const [showHud, setShowHud] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [mediaReady, setMediaReady] = useState(false);
  const [videoFailed, setVideoFailed] = useState(() => Date.parse(result.playbackExpiresAt) <= Date.now());
  let previous: ClipHudFrame | undefined;
  let next: ClipHudFrame | undefined;
  for (const item of frames) {
    if (item.offsetMs < offset - 0.5) previous = item;
    if (item.offsetMs > offset + 0.5) { next = item; break; }
  }
  const frame = frameAt(frames, offset);
  const joints = useMemo(() => [...new Set(frames.flatMap(({ angles }) => angles.map(({ joint }) => joint)))], [frames]);
  const groups = useMemo(() => markers.length ? markers.map((marker) => ({
    title: phaseName[marker.phase], offsetMs: marker.offsetMs, frame: frames.find(({ offsetMs }) => offsetMs === marker.offsetMs),
  })) : frames.length ? [{ title: "Movement", offsetMs: frames[0].offsetMs, frame: frames[0] }] : [], [frames, markers]);
  const starts = useMemo(() => markers.filter(({ phase }) => phase === "unit_turn"), [markers]);
  const hasTrace = useMemo(() => frames.some(racketHead), [frames]);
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
      setOffset(mediaTime * 1_000);
      request = player.requestVideoFrameCallback(sync);
    };
    request = player.requestVideoFrameCallback(sync);
    return () => player.cancelVideoFrameCallback(request);
  }, [playing, videoFailed]);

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
    else void player.play().catch(() => setVideoFailed(true));
  }

  return <Panel>
    <Text variant="subheading">Clip and movement</Text>
    {videoFailed ? <>
      <Feedback error={refreshFailed ? "We couldn't refresh playback. Try again." : "We couldn't play your clip."} />
      <div><Button variant="secondary" loading={refreshing} onPress={refreshPlayback}>Refresh playback</Button></div>
    </> : <>
      <div className="cs-clip-stage">
        <video ref={video} src={result.playbackUrl} preload="metadata" playsInline aria-label="Analyzed clip"
          onLoadedMetadata={() => setMediaReady(true)}
          onTimeUpdate={({ currentTarget }) => {
            if (currentTarget.paused || !currentTarget.requestVideoFrameCallback) setOffset(currentTarget.currentTime * 1_000);
          }}
          onSeeked={({ currentTarget }) => setOffset(currentTarget.currentTime * 1_000)}
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
          onError={() => setVideoFailed(true)} />
        {showHud && mediaReady && <ClipHud trace={trace} frame={inRange ? frame : undefined} />}
      </div>
      <div className="cs-field">
        <label htmlFor={scrubber}>Clip position</label>
        <input id={scrubber} className="cs-clip-scrubber" type="range" min={0} max={durationMs} step={1} value={Math.round(Math.min(offset, durationMs))}
          disabled={!mediaReady} aria-valuetext={timestamp(offset)} onChange={(event) => seek(event.target.valueAsNumber)} />
      </div>
      <div className="cs-row cs-cta">
        <Button variant="secondary" disabled={!mediaReady} onPress={togglePlay}>{playing ? "Pause clip" : "Play clip"}</Button>
        <Button variant="secondary" disabled={!mediaReady || !previous} onPress={() => previous && seek(previous.offsetMs)}>Previous frame</Button>
        <Button variant="secondary" disabled={!mediaReady || !next} onPress={() => next && seek(next.offsetMs)}>Next frame</Button>
        {!!frames.length && <span className="cs-tabs"><button type="button" aria-pressed={showHud} onClick={() => setShowHud(!showHud)}>Biomechanical HUD</button></span>}
      </div>
      {showHud && <Text>{hasTrace ? "The trace shows tracked racket-head positions. Body pose isn’t available." : "No racket-head trace is available for this clip."}</Text>}
      {!!markers.length && <div className="cs-row" role="group" aria-label="Stroke phases">
        {markers.map((marker, index) => <Button variant="secondary" disabled={!mediaReady} key={`${marker.phase}-${index}`}
          aria-label={`${phaseName[marker.phase]}, ${timestamp(marker.offsetMs)}`} onPress={() => seek(marker.offsetMs)}>{phaseName[marker.phase]}</Button>)}
      </div>}
    </>}
    {groups.length ? <ul className="cs-list cs-stack" aria-label="Movement callouts">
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
    </ul> : <Text>No movement details for this clip.</Text>}
  </Panel>;
}

export function AiCoachFeedback({ jobId, onBack, onDenied }: {
  jobId: string; onBack: () => void; onDenied: (code: string) => void;
}) {
  const resource = useResource(() => api.getAiCoachClipFeedback(jobId), jobId);
  const [fresh, setFresh] = useState<ClipFeedback>();
  const [denial, setDenial] = useState<AuthError>();
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [playbackRevision, setPlaybackRevision] = useState(0);
  const result = denial ? undefined : fresh ?? resource.data;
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
    if (refreshing) return;
    setRefreshing(true);
    setRefreshFailed(false);
    try {
      setFresh(await api.getAiCoachClipFeedback(jobId));
      setPlaybackRevision((revision) => revision + 1);
    } catch (failure) {
      if (failure instanceof AuthError && [401, 403, 404, 409].includes(failure.status ?? 0)) {
        setFresh(undefined);
        setDenial(failure);
      } else setRefreshFailed(true);
    } finally { setRefreshing(false); }
  }
  return <section className="cs-stack">
    <StepTitle>Clip feedback</StepTitle>
    <div><Button variant="secondary" onPress={onBack}>Back to clip analysis</Button></div>
    {result ? <>
      <Panel>
        <Text variant="subheading">Key takeaways</Text>
        <Text>Coaching guidance</Text>
        <ul className="cs-clip-takeaways">{result.summary.split(/\n+/).map((item) => item.trim()).filter(Boolean).map((item, index) => <li key={index}>{item}</li>)}</ul>
      </Panel>
      <ClipMovement key={playbackRevision} result={result}
        refreshPlayback={refreshPlayback} refreshing={refreshing} refreshFailed={refreshFailed} />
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
