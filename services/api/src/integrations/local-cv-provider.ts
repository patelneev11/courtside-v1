import { ReadStream } from "node:fs";
import { LocalCvClipProvider } from "@courtside/ai-coach";
import { IntegrationError } from "@courtside/integrations";
import type { ClipVideoStorage } from "../db/clip-video-storage.js";

export function createLocalCvProvider(clipVideo: ClipVideoStorage) {
  return new LocalCvClipProvider({
    async resolveVideoPath(uploadId) {
      try {
        const { stream } = await clipVideo.openRangeStream(uploadId);
        stream?.destroy();
        return stream instanceof ReadStream && typeof stream.path === "string" ? stream.path : null;
      } catch (error) {
        if (error instanceof IntegrationError && error.code === "video_not_found") return null;
        throw error;
      }
    },
  });
}
