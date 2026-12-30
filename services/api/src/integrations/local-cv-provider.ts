import { createWriteStream } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { LocalCvClipProvider, ProviderError, type ClipProvider } from "@courtside/ai-coach";
import { IntegrationError } from "@courtside/integrations";
import type { ClipVideoStorage } from "../db/clip-video-storage.js";

export function createLocalCvProvider(clipVideo: ClipVideoStorage): ClipProvider {
  return {
    mode: "sandbox",
    async analyze(input) {
      const media = await clipVideo.openRangeStream(input.clip.uploadId).catch((error: unknown) => {
        if (error instanceof IntegrationError && error.code === "video_not_found") {
          throw new ProviderError("no_video_uploaded", false);
        }
        throw error;
      });
      if (!media.stream) throw new ProviderError("no_video_uploaded", false);
      let dir: string | undefined;
      try {
        dir = await mkdtemp(join(await realpath(tmpdir()), "courtside-api-cv-"));
        const path = join(dir, "clip");
        await pipeline(media.stream, createWriteStream(path, { flags: "wx", mode: 0o600 }), { signal: input.signal });
        return await new LocalCvClipProvider({ allowedRoot: dir, resolveVideoPath: () => ({
          path, contentType: media.headers["Content-Type"],
        }) }).analyze(input);
      } finally {
        media.stream.destroy();
        if (dir) await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
