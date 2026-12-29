import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalVideoStorageAdapter } from "@courtside/integrations";

export const maxClipBytes = 50 * 1024 * 1024;

export type ClipVideoStorage = Pick<LocalVideoStorageAdapter, "writeUpload" | "headObject" | "openRangeStream" | "hardDelete">;

export function createClipVideoStorage(origin: string, authSecret: string): ClipVideoStorage {
  return new LocalVideoStorageAdapter({
    rootDir: process.env.CLIP_STORAGE_DIR || join(tmpdir(), "courtside-ai-coach-clips"),
    baseUrl: origin,
    signingSecret: authSecret,
  });
}
