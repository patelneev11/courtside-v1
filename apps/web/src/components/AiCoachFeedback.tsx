"use client";

import { Button, Text } from "@courtside/ui/web";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { api, type ClipFeedback, type ClipHudFrame, type ClipStrokeMarker } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { Feedback, Panel, StepTitle, useResource } from "./Phase2";

const phaseName: Record<ClipStrokeMarker["phase"], string> = {
  unit_turn: "Unit turn", contact: "Contact", follow_through: "Follow-through",
};
const metricName = (joint: string) => joint.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ");
const measurement = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const timestamp = (ms: number) => `${(ms / 1_000).toFixed(2)} s`;

function closestFrame(frames: ClipHudFrame[], offset: number) {
  let min = 0, max = frames.length;
  while (min < max) {
    const mid = Math.floor((min + max) / 2);
    if (frames[mid].offsetMs < offset) min = mid + 1;
    else max = mid;
  }
  const earlier = frames[min - 1], later = frames[min];
  return !earlier || later && later.offsetMs - offset < offset - earlier.offsetMs ? later : earlier;
}

function Silhouette({ frame }: { frame: ClipHudFrame }) {
  const { points } = frame;
  const xs = points.map((point) => point.x * 100);
  const ys = points.map((point) => point.y * 100);
  const left = Math.min(...xs), top = Math.min(...ys);
  const width = Math.max(...xs) - left, height = Math.max(...ys) - top;
  return <svg className="cs-clip-overlay" aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
    {width > 0 && height > 0 && <svg x={left} y={top} width={width} height={height} viewBox="0 0 100 100">
      <path className="cs-clip-silhouette" d="M52 8a8 8 0 1 1 16 0 8 8 0 0 1-16 0ZM51 18Q60 15 68 21l13 12 10-10 6 5-12 15q-4 4-8 1l-11-8-5 18 16 14q3 3 1 8l-9 19-12-2 8-20-14-10-14 13-14 15-11-3 15-20 14-19 6-17-14 8-18-7 4-8 15 4Z" />
    </svg>}
    {points.map(({ landmark, x, y }, index) => <circle key={`${landmark}-${index}`} cx={x * 100} cy={y * 100} r="0.9" />)}
  </svg>;
}

function ClipMovement({ result, refreshPlayback, refreshing, refreshFailed }: {
  result: ClipFeedback; refreshPlayback: () => void; refreshing: boolean; refreshFailed: boolean;
}) {
  const { hud: { durationMs, frames, markers } } = result;
  const video = useRef<HTMLVideoElement>(null);
  const scrubber = useId();
  const [offset, setOffset] = useState(0);
  const [showHud, setShowHud] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [mediaReady, setMediaReady] = useState(false);
  const [videoFailed, setVideoFailed] = useState(() => Date.parse(result.playbackExpiresAt) <= Date.now());
  let previous: ClipHudFrame | undefined;
  let next: ClipHudFrame | undefined;
  for (const item of frames) {
    if (item.offsetMs < offset - 0.5) previous = item;
    if (item.offsetMs > offset + 0.5) { next = item; break; }
  }
  const frame = closestFrame(frames, offset);
  const joints = [...new Set(frames.flatMap(({ angles }) => angles.map(({ joint }) => joint)))];
  const groups = markers.length ? markers.map((marker) => ({ title: phaseName[marker.phase], offsetMs: marker.offsetMs, frame: closestFrame(frames, marker.offsetMs) })) :
    frame ? [{ title: "Movement", offsetMs: frame.offsetMs, frame }] : [];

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
          onTimeUpdate={(event) => setOffset(event.currentTarget.currentTime * 1_000)}
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
          onError={() => setVideoFailed(true)} />
        {showHud && !!frame?.points.length && <Silhouette frame={frame} />}
      </div>
      <div className="cs-field">
        <label htmlFor={scrubber}>Clip position</label>
        <input id={scrubber} className="cs-clip-scrubber" type="range" min={0} max={durationMs} step={1} value={Math.round(Math.min(offset, durationMs))}
          disabled={!mediaReady} aria-valuetext={timestamp(offset)} onChange={(event) => seek(event.target.valueAsNumber)} />
      </div>
      <div className="cs-row cs-cta">
        <Button variant="secondary" onPress={togglePlay}>{playing ? "Pause clip" : "Play clip"}</Button>
        <Button variant="secondary" disabled={!mediaReady || !previous} onPress={() => previous && seek(previous.offsetMs)}>Previous frame</Button>
        <Button variant="secondary" disabled={!mediaReady || !next} onPress={() => next && seek(next.offsetMs)}>Next frame</Button>
        {!!frames.length && <span className="cs-tabs"><button type="button" aria-pressed={showHud} onClick={() => setShowHud(!showHud)}>Biomechanical HUD</button></span>}
      </div>
      {showHud && <Text>The silhouette illustrates an athletic stance; the dots show measured landmarks.</Text>}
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
