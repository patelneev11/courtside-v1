import { createElement, useEffect, useRef, type ReactNode } from "react";
import { View } from "react-native";
import { radii } from "@courtside/ui/tokens";

/** `id` changes on every request, so repeating a position seeks again. */
export type Seek = { positionMs: number; id: number };
export type Playback = { positionMs: number; width: number; height: number };

export type ClipVideoProps = {
  url: string; seek: Seek | undefined; onError: () => void; onProgress?: (playback: Playback) => void; overlay?: ReactNode;
};

export function ClipVideo({ url, seek, onError, onProgress, overlay }: ClipVideoProps) {
  const video = useRef<HTMLVideoElement>(null);
  const report = useRef(onProgress);
  report.current = onProgress;
  useEffect(() => {
    if (!seek || !video.current) return;
    video.current.pause();
    video.current.currentTime = seek.positionMs / 1000;
  }, [seek]);

  // Drops the buffered media along with the signed URL.
  useEffect(() => {
    const element = video.current;
    return () => {
      if (!element) return;
      element.removeAttribute("src");
      element.load?.();
    };
  }, []);

  // `timeupdate` fires only a few times a second, too coarse to keep tracking lines on a swing.
  useEffect(() => {
    let frame = 0;
    let last = -1;
    const tick = () => {
      const element = video.current;
      if (element?.videoWidth && element.currentTime !== last) {
        last = element.currentTime;
        report.current?.({ positionMs: last * 1000, width: element.videoWidth, height: element.videoHeight });
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  return createElement(View, { style: { borderRadius: radii.control, overflow: "hidden" } },
    createElement("video", {
      ref: video, src: url, controls: true, playsInline: true, preload: "metadata",
      "aria-label": "Your analyzed clip", onError,
      style: { display: "block", width: "100%", maxHeight: 420 },
    }),
    overlay,
  );
}
