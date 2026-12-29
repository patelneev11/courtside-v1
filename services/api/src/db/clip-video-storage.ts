import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalVideoStorageAdapter } from "@courtside/integrations";

export const maxClipBytes = 50 * 1024 * 1024;

export type ClipVideoStorage = Pick<LocalVideoStorageAdapter, "writeUpload" | "headObject" | "openRangeStream" | "hardDelete">;

export function createClipVideoStorage(origin: string, authSecret: string): ClipVideoStorage {
  if (!process.env.CLIP_STORAGE_DIR && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(origin).hostname)) {
    throw new Error("CLIP_STORAGE_DIR is required outside loopback");
  }
  return new LocalVideoStorageAdapter({
    rootDir: process.env.CLIP_STORAGE_DIR || join(tmpdir(), "courtside-ai-coach-clips"),
    baseUrl: origin,
    signingSecret: authSecret,
  });
}
