import { buffer } from "node:stream/consumers";
import { ProviderError, callUsageSchema, type ClipProvider } from "@courtside/ai-coach";
import { IntegrationError } from "@courtside/integrations";
import type { ClipVideoStorage } from "../db/clip-video-storage.js";

type WorkerOptions = {
  workerUrl: string;
  clipVideo: ClipVideoStorage;
  token?: string;
  maxResponseBytes?: number;
};

export const unconfiguredCvWorker: ClipProvider = {
  mode: "sandbox",
  async analyze() { throw new ProviderError("cv_worker_unconfigured", false); },
};

export function createCvWorkerProvider({ workerUrl, clipVideo, token, maxResponseBytes = 1024 * 1024 }: WorkerOptions): ClipProvider {
  const url = `${workerUrl.replace(/\/+$/, "")}/analyze`;
  return {
    mode: "sandbox",
    async analyze({ clip, maxInputTokens, maxOutputTokens, timeoutMs, signal }) {
      const { uploadId, durationMs } = clip;
      const media = await clipVideo.openRangeStream(uploadId).catch((error: unknown) => {
        if (error instanceof IntegrationError && error.code === "video_not_found") {
          throw new ProviderError("clip_media_missing", false);
        }
        throw error;
      });
      const bytes = media.stream && await buffer(media.stream).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (!bytes?.length) throw new ProviderError("clip_media_missing", false);
      const contentType = media.headers["Content-Type"];
      const sizeBytes = bytes.length;
      const body = new FormData();
      body.set("video", new Blob([new Uint8Array(bytes)], { type: contentType }), uploadId);
      body.set("metadata", JSON.stringify({ uploadId, contentType, sizeBytes, durationMs, maxInputTokens, maxOutputTokens, timeoutMs }));

      let payload: Uint8Array[];
      try {
        const response = await fetch(url, {
          method: "POST", body, signal, redirect: "error", headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new ProviderError("cv_worker_http_error", response.status >= 500 || response.status === 429 || response.status === 408);
        }
        payload = [];
        let size = 0;
        if (response.body) {
          for await (const chunk of response.body) {
            size += chunk.byteLength;
            if (size > maxResponseBytes) throw new ProviderError("cv_worker_response_too_large", false);
            payload.push(chunk);
          }
        }
      } catch (error) {
        if (error instanceof ProviderError) throw error;
        throw new ProviderError("cv_worker_network_error", true);
      }
      try {
        const { result, usage } = JSON.parse(Buffer.concat(payload).toString()) as Record<string, unknown>;
        if (typeof result !== "string" && (typeof result !== "object" || result === null || Array.isArray(result))) {
          throw new Error("Invalid CV result");
        }
        return { result: typeof result === "string" ? result : JSON.stringify(result), usage: callUsageSchema.parse(usage) };
      } catch {
        throw new ProviderError("cv_worker_invalid_response", false);
      }
    },
  };
}
