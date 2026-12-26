import { createElement, useCallback, useEffect, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { Button, Card, Text } from "@courtside/ui/native";
import { radii, spacing } from "@courtside/ui/tokens";
import { getClipFeedback, type ClipFeedback } from "../api/ai-coach";
import { validHud } from "./clip-hud";
import { ClipHudView } from "./ClipHudView";
import { clipRestriction, errorCode, Failure, Status, supportText, useForeground } from "./controls";

const messages: Record<string, string> = {
  AI_COACH_JOB_NOT_FOUND: "This analysis is unavailable.",
  AI_COACH_FEEDBACK_UNAVAILABLE: "Feedback isn't available. Check the analysis status.",
  NETWORK_ERROR: "You're offline. Check your connection and try again.",
};

export function ClipFeedbackView({ token, jobId, onBack, onConsentLost, onRestricted }: {
  token: string; jobId: string; onBack: () => void; onConsentLost: () => void; onRestricted: (code: string) => void;
}) {
  const [result, setResult] = useState<ClipFeedback>();
  const [error, setError] = useState<string>();
  const [playbackFailed, setPlaybackFailed] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const foreground = useForeground();

  const load = useCallback(async (live: () => boolean = () => true) => {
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
      setError((messages[code] ?? "We couldn't load your feedback. Try again.") + supportText(cause));
    }
  }, [token, jobId, onConsentLost, onRestricted]);

  // Re-read on return so that revoked or deleted results don't stay on screen.
  useEffect(() => {
    if (!foreground) return;
    let live = true;
    void load(() => live);
    return () => { live = false; };
  }, [load, foreground]);

  const expiresAt = result ? Date.parse(result.playbackExpiresAt) : undefined;
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(() => setPlaybackFailed(true), Math.max(0, Math.min(expiresAt - Date.now(), 2_147_483_647)));
    return () => clearTimeout(timer);
  }, [expiresAt]);

  const hud = result && validHud(result.hud);
  const playable = !!result && !playbackFailed && result.playbackUrl.startsWith("https://");
  return (
    <View style={{ gap: spacing.lg }}>
      <Status message={!result && !error ? "Loading feedback…" : undefined} />
      <Failure message={error}>
        <Button variant="secondary" onPress={() => { setError(undefined); void load(); }}>Try again</Button>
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
        {Platform.OS !== "web" ? <Text>Video playback isn't available in this app yet. Your feedback and movement details are below.</Text>
          : playable ? createElement("video", {
            ref: video, src: result.playbackUrl, controls: true, playsInline: true, preload: "metadata",
            "aria-label": "Your analyzed clip", onError: () => setPlaybackFailed(true),
            style: { width: "100%", maxHeight: 360, borderRadius: radii.control },
          }) : <View style={{ gap: spacing.sm }}>
            <Failure message="Video playback isn't available. Your feedback is still here." />
            <Button variant="secondary" onPress={() => { void load(); }}>Refresh video</Button>
          </View>}
        <ClipHudView hud={hud} onSeek={(offsetMs) => {
          if (!video.current) return;
          video.current.pause();
          video.current.currentTime = offsetMs / 1000;
        }} />
      </>}
      <Button variant="ghost" onPress={onBack}>Back to AI Coach</Button>
    </View>
  );
}
