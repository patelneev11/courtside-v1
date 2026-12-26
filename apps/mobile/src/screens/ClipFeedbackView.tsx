import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { getClipFeedback, type ClipFeedback } from "../api/ai-coach";
import { validHud } from "./clip-hud";
import { ClipHudView } from "./ClipHudView";
import { ClipVideo, type Seek } from "./ClipVideo";
import { clipRestriction, errorCode, Failure, Status, supportText, useForeground } from "./controls";

const messages: Record<string, string> = {
  AI_COACH_JOB_NOT_FOUND: "This analysis is unavailable.",
  AI_COACH_FEEDBACK_UNAVAILABLE: "Feedback isn't available. Check the analysis status.",
  NETWORK_ERROR: "You're offline. Check your connection and try again.",
};

export function ClipFeedbackView({ token, jobId, active, onBack, onCheckStatus, onConsentLost, onRestricted }: {
  token: string; jobId: string; active: boolean; onBack: () => void; onCheckStatus: () => void;
  onConsentLost: () => void; onRestricted: (code: string) => void;
}) {
  const [result, setResult] = useState<ClipFeedback>();
  const [error, setError] = useState<{ code: string; message: string }>();
  const [playbackFailed, setPlaybackFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [seek, setSeek] = useState<Seek>();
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
      if (code !== "NETWORK_ERROR") setResult(undefined);
      setError({ code, message: (messages[code] ?? "We couldn't load your feedback. Try again.") + supportText(cause) });
    }
  }, [token, jobId, onConsentLost, onRestricted]);

  // Re-read on return so that revoked or deleted results don't stay on screen.
  useEffect(() => {
    if (!active || !foreground) return;
    let live = true;
    void load(() => live);
    return () => { live = false; };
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
        {playable ? active && foreground && <ClipVideo key={result.playbackUrl} url={result.playbackUrl} seek={seek}
          onError={() => setPlaybackFailed(true)} /> : <View style={{ gap: spacing.sm }}>
            <Failure message="Video playback isn't available. Your feedback is still here." />
            <Button variant="secondary" onPress={refresh}>Refresh video</Button>
          </View>}
        <ClipHudView hud={hud} onSeek={(positionMs) => setSeek((last) => ({ positionMs, id: (last?.id ?? 0) + 1 }))} />
      </>}
      <Button variant="ghost" onPress={onBack}>Back to AI Coach</Button>
    </View>
  );
}
