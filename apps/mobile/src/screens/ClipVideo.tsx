import { createElement, useEffect, useRef } from "react";
import { radii } from "@courtside/ui/tokens";

/** `id` changes on every request, so repeating a position seeks again. */
export type Seek = { positionMs: number; id: number };

export type ClipVideoProps = { url: string; seek: Seek | undefined; onError: () => void };

export function ClipVideo({ url, seek, onError }: ClipVideoProps) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (!seek || !video.current) return;
    video.current.pause();
    video.current.currentTime = seek.positionMs / 1000;
  }, [seek]);

  return createElement("video", {
    ref: video, src: url, controls: true, playsInline: true, preload: "metadata",
    "aria-label": "Your analyzed clip", onError,
    style: { width: "100%", maxHeight: 360, borderRadius: radii.control },
  });
}
