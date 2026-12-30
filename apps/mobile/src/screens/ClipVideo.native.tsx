import { useEffect, useState } from "react";
import { requireNativeView, requireOptionalNativeModule } from "expo";
import { View, type ViewStyle } from "react-native";
import { Button, Text } from "@courtside/ui/native";
import { radii, spacing } from "@courtside/ui/tokens";
import type { ClipVideoProps, Playback } from "./ClipVideo";

const playerName = "CourtsideClipPlayer";
const Player = requireOptionalNativeModule(playerName) ? requireNativeView<{
  url: string;
  playing: boolean;
  seek: { positionMs: number; id: number };
  style: ViewStyle;
  onPlaybackError: () => void;
  onPlaybackEnd: () => void;
  onPlaybackProgress: (event: { nativeEvent: Playback }) => void;
}>(playerName) : undefined;

export function ClipVideo({ url, seek, onError, onProgress, overlay }: ClipVideoProps) {
  const [playing, setPlaying] = useState(false);
  useEffect(() => { setPlaying(false); }, [seek]);

  if (!Player) return <Text>Video playback requires the Courtside development build.</Text>;
  return <View style={{ gap: spacing.sm }}>
    <View style={{ borderRadius: radii.control, overflow: "hidden" }}>
      <Player url={url} playing={playing} seek={seek ?? { positionMs: 0, id: 0 }}
        style={{ width: "100%", aspectRatio: 16 / 9 }}
        onPlaybackError={onError} onPlaybackEnd={() => setPlaying(false)}
        onPlaybackProgress={(event) => onProgress?.(event.nativeEvent)} />
      {overlay}
    </View>
    <Button variant="secondary" onPress={() => setPlaying(!playing)}>{playing ? "Pause clip" : "Play clip"}</Button>
  </View>;
}
