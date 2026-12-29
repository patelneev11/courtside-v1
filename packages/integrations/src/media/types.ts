import type { Readable } from "node:stream";

export type AllowedVideoMimeType = "video/mp4" | "video/quicktime" | "video/webm";

export interface VideoUploadOptions {
  contentType: AllowedVideoMimeType;
  sizeBytes: number;
  ttlSeconds?: number;
}

export interface VideoPlaybackOptions {
  ttlSeconds?: number;
  contentType?: AllowedVideoMimeType;
}

export interface VideoStorageGrant {
  key: string;
  url: string;
  method: "PUT" | "GET";
  expiresAt: string;
  headers: Record<string, string>;
}

export interface VideoObjectMetadata {
  key: string;
  contentType: string;
  sizeBytes: number;
}

export interface VideoDeleteResult {
  key: string;
  deleted: boolean;
}

export interface VideoRange {
  status: 200 | 206 | 416;
  start: number;
  end: number;
  contentLength: number;
  headers: Record<string, string>;
}

export interface VideoRangeStream {
  status: VideoRange["status"];
  headers: VideoRange["headers"];
  stream: Readable | null;
}

export interface VideoStorageAdapter {
  createPresignedUpload(key: string, options: VideoUploadOptions): Promise<VideoStorageGrant>;
  createPresignedPlayback(key: string, options?: VideoPlaybackOptions): Promise<VideoStorageGrant>;
  headObject(key: string): Promise<VideoObjectMetadata | null>;
  hardDelete(key: string): Promise<VideoDeleteResult>;
}
