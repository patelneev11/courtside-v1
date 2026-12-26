import { useEffect, useState } from "react";
import { requireNativeView, requireOptionalNativeModule } from "expo";
import { View, type ViewStyle } from "react-native";
import { Button, Text } from "@courtside/ui/native";
import { radii, spacing } from "@courtside/ui/tokens";
import type { ClipVideoProps } from "./ClipVideo";

const playerName = "CourtsideClipPlayer";
const Player = requireOptionalNativeModule(playerName) ? requireNativeView<{
  url: string;
  playing: boolean;
  positionMs: number;
  style: ViewStyle;
  onPlaybackError: () => void;
  onPlaybackEnd: () => void;
}>(playerName) : undefined;

export function ClipVideo({ url, seek, onError }: ClipVideoProps) {
  const [playing, setPlaying] = useState(false);
  useEffect(() => { setPlaying(false); }, [seek]);

  if (!Player) return <Text>Video playback requires the Courtside development build.</Text>;
  return <View style={{ gap: spacing.sm }}>
    <Player url={url} playing={playing} positionMs={seek?.positionMs ?? 0}
      style={{ width: "100%", aspectRatio: 16 / 9, borderRadius: radii.control, overflow: "hidden" }}
      onPlaybackError={onError} onPlaybackEnd={() => setPlaying(false)} />
    <Button variant="secondary" onPress={() => setPlaying(!playing)}>{playing ? "Pause clip" : "Play clip"}</Button>
  </View>;
}
