import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { buffer } from "node:stream/consumers";
import { ProviderError, callUsageSchema, type ClipProvider } from "@courtside/ai-coach";
import { IntegrationError } from "@courtside/integrations";
import type { ClipVideoStorage } from "../db/clip-video-storage.js";
import { cvWorkerTarget } from "./cv-worker-url.js";

type WorkerOptions = {
  workerUrl: string;
  clipVideo: ClipVideoStorage;
  token?: string;
  allowedHosts?: string;
  maxResponseBytes?: number;
};

export const unconfiguredCvWorker: ClipProvider = {
  mode: "sandbox",
  async analyze() { throw new ProviderError("cv_worker_unconfigured", false); },
};

export function createCvWorkerProvider({ workerUrl, clipVideo, token, allowedHosts, maxResponseBytes = 1024 * 1024 }: WorkerOptions): ClipProvider {
  const { url, resolve } = cvWorkerTarget(workerUrl, allowedHosts);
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
        const multipart = new Request(url, { method: "POST", body });
        const bytes = Buffer.from(await multipart.arrayBuffer());
        const { address, family } = await resolve();
        const request = url.protocol === "https:" ? httpsRequest : httpRequest;
        const response = await new Promise<IncomingMessage>((resolve, reject) => {
          const req = request(url, {
            method: "POST", signal, agent: false, family,
            lookup: (_host, _options, callback) => callback(null, address, family),
            headers: {
              "Content-Type": multipart.headers.get("content-type")!,
              "Content-Length": bytes.length,
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
          }, resolve);
          req.on("error", reject);
          req.end(bytes);
        });
        const status = response.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          response.destroy();
          throw new ProviderError("cv_worker_http_error", status >= 500 || status === 429 || status === 408);
        }
        payload = [];
        let size = 0;
        for await (const chunk of response) {
          size += chunk.byteLength;
          if (size > maxResponseBytes) throw new ProviderError("cv_worker_response_too_large", false);
          payload.push(chunk);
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
