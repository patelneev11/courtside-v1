import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { Button, Card, Text, ThemeProvider } from "@courtside/ui/native";
import { radii, spacing } from "@courtside/ui/tokens";
import { getClipFeedback, type Biomechanics, type ClipFeedback } from "../api/ai-coach";
import { nearestFrame, validHud } from "./clip-hud";
import { HudOverlay, type HudLayer } from "./HudOverlay";
import { hudColors } from "../design/brand";
import { HudCallout } from "../design/components";
import { ClipHudView } from "./ClipHudView";
import { ClipVideo, type Playback, type Seek } from "./ClipVideo";
import { clipRestriction, errorCode, Failure, Status, supportText, useForeground } from "./controls";

const messages: Record<string, string> = {
  AI_COACH_JOB_NOT_FOUND: "This analysis is unavailable.",
  AI_COACH_FEEDBACK_UNAVAILABLE: "Feedback isn't available. Check the analysis status.",
  NETWORK_ERROR: "You're offline. Check your connection and try again.",
};

const readings: [keyof Biomechanics, string, string][] = [
  ["hipRotationDeg", "Hip rotation", "°"], ["shoulderRotationDeg", "Shoulder rotation", "°"], ["kneeBendDeg", "Knee bend", "°"],
  ["elbowExtensionDeg", "Elbow extension", "°"], ["contactPointHeightM", "Contact height", "m"], ["tossOffsetM", "Toss offset", "m"],
  ["racketHeadSpeedMps", "Racket-head speed", "m/s"],
];

const layerNames: Record<HudLayer, string> = { Skeleton: "Tracking", "Swing path": "Wrist path", Angles: "Angles" };

export function ClipFeedbackView({ token, jobId, active, onBack, onCheckStatus, onConsentLost, onRestricted }: {
  token: string; jobId: string; active: boolean; onBack: () => void; onCheckStatus: () => void;
  onConsentLost: () => void; onRestricted: (code: string) => void;
}) {
  const [result, setResult] = useState<ClipFeedback>();
  const [error, setError] = useState<{ code: string; message: string }>();
  const [playbackFailed, setPlaybackFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [seek, setSeek] = useState<Seek>();
  const [playback, setPlayback] = useState<Playback>();
  const [layers, setLayers] = useState<HudLayer[]>(["Skeleton", "Swing path", "Angles"]);
  const foreground = useForeground();

  const load = useCallback(async (live: () => boolean) => {
    try {
      const next = await getClipFeedback(token, jobId);
      if (!live()) return;
      setResult(next);
      setError(undefined);
      setPlaybackFailed(false);
    } catch (cause) {
      if (!live()) return;
      const code = errorCode(cause) ?? "";
      if (code === "CONSENT_REQUIRED") {
        onConsentLost();
        return;
      }
      if (clipRestriction(code)) {
        onRestricted(code);
        return;
      }
      setError({ code, message: (messages[code] ?? "We couldn't load your feedback. Try again.") + supportText(cause) });
    }
  }, [token, jobId, onConsentLost, onRestricted]);

  // Re-read on return so that revoked or deleted results don't stay on screen.
  useEffect(() => {
    if (!active || !foreground) return;
    let live = true;
    void load(() => live);
    // Nothing granted earlier stays mounted while the next read checks it again.
    return () => {
      live = false;
      setResult(undefined);
      setPlayback(undefined);
    };
  }, [load, active, foreground, revision]);

  function refresh() {
    setError(undefined);
    setRevision((value) => value + 1);
  }

  const expiresAt = result ? Date.parse(result.playbackExpiresAt) : undefined;
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(() => setPlaybackFailed(true), Math.max(0, Math.min(expiresAt - Date.now(), 2_147_483_647)));
    return () => clearTimeout(timer);
  }, [expiresAt]);

  const hud = result && validHud(result.hud);
  const playable = !!result && !playbackFailed && !!expiresAt && expiresAt > Date.now() && result.playbackUrl.startsWith("https://");
  return (
    <View style={{ gap: spacing.lg }}>
      <Status message={!result && !error ? "Loading feedback…" : undefined} />
      <Failure message={error?.message}>
        {error?.code === "AI_COACH_FEEDBACK_UNAVAILABLE" || error?.code === "AI_COACH_JOB_NOT_FOUND"
          ? <Button variant="secondary" onPress={onCheckStatus}>Check status</Button>
          : <Button variant="secondary" onPress={refresh}>Try again</Button>}
      </Failure>
      {result && hud && <>
        <ThemeProvider mode="dark">
          <View style={{ backgroundColor: hudColors.bg, borderRadius: radii.card, borderWidth: 1, borderColor: hudColors.line, padding: spacing.md, gap: spacing.md }}>
            <Text variant="subheading">Jarvis motion analysis</Text>
            {playable ? active && foreground && <ClipVideo key={result.playbackUrl} url={result.playbackUrl} seek={seek}
              onError={() => setPlaybackFailed(true)} onProgress={setPlayback}
              overlay={hud.frames.length ? <HudOverlay frames={hud.frames} layers={layers} video={playback}
                frame={hud.frames[nearestFrame(hud.frames, playback?.positionMs ?? 0)]} /> : undefined} /> : <View style={{ gap: spacing.sm }}>
                <Failure message="Video playback isn't available. Your feedback is still here." />
                <Button variant="secondary" onPress={refresh}>Refresh video</Button>
              </View>}
            {playable && !!hud.frames.length && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
              {(["Skeleton", "Swing path", "Angles"] as const).map((layer) => {
                const on = layers.includes(layer);
                return <Button key={layer} variant={on ? "primary" : "secondary"} accessibilityLabel={`${layerNames[layer]} overlay ${on ? "on" : "off"}`}
                  onPress={() => setLayers(on ? layers.filter((item) => item !== layer) : [...layers, layer])}>{layerNames[layer]}</Button>;
              })}
            </View>}
            <ClipHudView hud={hud} playbackMs={playback?.positionMs}
              onSeek={(positionMs) => setSeek((last) => ({ positionMs, id: (last?.id ?? 0) + 1 }))} />
            {hud.biomechanics && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
              {readings.map(([name, label, unit]) => {
                const reading = hud.biomechanics?.[name];
                const value = reading?.measurementStatus === "measured" && Number.isFinite(reading.value)
                  ? Math.round(reading.value! * 100) / 100 : undefined;
                return <HudCallout key={name} label={label} value={value} unit={unit} />;
              })}
            </View>}
          </View>
        </ThemeProvider>
        <Card>
          <View style={{ gap: spacing.sm }}>
            <Text variant="subheading">Summary</Text>
            <Text>{result.summary}</Text>
            <Text variant="subheading">Recommendations</Text>
            {result.recommendations.length
              ? result.recommendations.slice(0, 8).map((item, index) => <Text key={index}>{index + 1}. {item}</Text>)
              : <Text>No recommendations for this clip.</Text>}
            <Text variant="caption">This isn't medical advice. If something hurts, stop and see a qualified health professional.</Text>
          </View>
        </Card>
      </>}
      <Button variant="ghost" onPress={onBack}>Back to AI Coach</Button>
    </View>
  );
}
