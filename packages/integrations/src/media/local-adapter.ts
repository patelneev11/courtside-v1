import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { IntegrationError } from "../resilience.js";
import { grantTtlSeconds } from "./expiry.js";
import { parseHttpRange } from "./range.js";
import type {
  AllowedVideoMimeType,
  VideoDeleteResult,
  VideoObjectMetadata,
  VideoPlaybackOptions,
  VideoRangeStream,
  VideoStorageAdapter,
  VideoStorageGrant,
  VideoUploadOptions,
} from "./types.js";
import { assertAllowedVideoMimeType, assertSafeStorageKey, validateVideoMagicBytes, validateVideoSize } from "./validation.js";

export interface LocalVideoStorageOptions {
  rootDir: string;
  baseUrl: string;
  signingSecret: string | Uint8Array;
}

export interface LocalVideoWriteOptions {
  contentType: AllowedVideoMimeType;
  maxBytes?: number;
}

export type LocalVideoGrantClaims = { key: string; expiresAt: number } & (
  | { method: "PUT"; contentType: AllowedVideoMimeType; sizeBytes: number }
  | { method: "GET" }
);

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

async function unlinkIfPresent(path: string): Promise<boolean> {
  try {
    await unlink(path);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

function invalidGrant(): IntegrationError {
  return new IntegrationError({
    code: "invalid_video_grant", provider: "local-media", userMessage: "The video grant is invalid or expired.",
  });
}

export class LocalVideoStorageAdapter implements VideoStorageAdapter {
  private readonly rootDir: string;
  private readonly baseUrl: URL;
  private readonly signingSecret: Buffer;

  constructor({ rootDir, baseUrl, signingSecret }: LocalVideoStorageOptions) {
    this.rootDir = resolve(rootDir);
    this.baseUrl = new URL(baseUrl);
    this.signingSecret = typeof signingSecret === "string" ? Buffer.from(signingSecret) : Buffer.from(signingSecret);
    if (this.signingSecret.length === 0 || !["http:", "https:"].includes(this.baseUrl.protocol) ||
        this.baseUrl.username || this.baseUrl.password || this.baseUrl.hash) {
      throw new TypeError("Local video storage requires an HTTP(S) URL and a signing secret");
    }
  }

  async createPresignedUpload(key: string, { contentType, sizeBytes, ttlSeconds }: VideoUploadOptions): Promise<VideoStorageGrant> {
    assertSafeStorageKey(key);
    assertAllowedVideoMimeType(contentType);
    validateVideoSize(sizeBytes);
    return this.signGrant({ key, method: "PUT", contentType, sizeBytes, expiresAt: this.expiry(ttlSeconds) }, {
      "Content-Type": contentType,
      "Content-Length": String(sizeBytes),
    });
  }

  async createPresignedPlayback(key: string, { ttlSeconds }: VideoPlaybackOptions = {}): Promise<VideoStorageGrant> {
    assertSafeStorageKey(key);
    return this.signGrant({ key, method: "GET", expiresAt: this.expiry(ttlSeconds) }, {});
  }

  verifySignedGrant(url: string | URL, method: VideoStorageGrant["method"]): LocalVideoGrantClaims {
    const parsed = URL.parse(url.toString());
    if (!parsed || parsed.origin !== this.baseUrl.origin || parsed.pathname !== this.baseUrl.pathname) {
      throw invalidGrant();
    }
    const payload = parsed.searchParams.get("grant");
    const signature = parsed.searchParams.get("signature");
    if (!payload || !signature || !/^[a-f0-9]{64}$/.test(signature) ||
        !timingSafeEqual(this.signature(payload), Buffer.from(signature, "hex"))) {
      throw invalidGrant();
    }

    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as LocalVideoGrantClaims;
    if (claims.method !== method || claims.expiresAt <= Date.now()) throw invalidGrant();
    return claims;
  }

  async writeUpload(key: string, data: Uint8Array, { contentType, maxBytes }: LocalVideoWriteOptions): Promise<VideoObjectMetadata> {
    const { blobPath, metadataPath } = this.paths(key);
    validateVideoSize(data.byteLength, maxBytes);
    const bytes = Buffer.from(data);
    validateVideoMagicBytes(bytes, contentType);
    const metadata = { key, contentType, sizeBytes: bytes.byteLength };
    await mkdir(this.rootDir, { recursive: true, mode: 0o700 });
    const suffix = `.${randomUUID()}.tmp`;
    const tempBlob = blobPath + suffix;
    const tempMetadata = metadataPath + suffix;
    try {
      await writeFile(tempBlob, bytes, { flag: "wx", mode: 0o600 });
      await writeFile(tempMetadata, JSON.stringify({ contentType }), { flag: "wx", mode: 0o600 });
      await rename(tempMetadata, metadataPath);
      await rename(tempBlob, blobPath);
    } finally {
      await Promise.all([unlinkIfPresent(tempBlob), unlinkIfPresent(tempMetadata)]);
    }
    return metadata;
  }

  async headObject(key: string): Promise<VideoObjectMetadata | null> {
    const { blobPath, metadataPath } = this.paths(key);
    try {
      const [file, sidecar] = await Promise.all([stat(blobPath), readFile(metadataPath, "utf8")]);
      const { contentType } = JSON.parse(sidecar) as Pick<VideoObjectMetadata, "contentType">;
      return { key, contentType, sizeBytes: file.size };
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async openRangeStream(key: string, rangeHeader?: string): Promise<VideoRangeStream> {
    const metadata = await this.headObject(key);
    if (!metadata) {
      throw new IntegrationError({
        code: "video_not_found", provider: "local-media", userMessage: "The video could not be found.",
      });
    }
    const { status, headers, start, end } = parseHttpRange(rangeHeader, metadata.sizeBytes);
    return {
      status,
      headers: { ...headers, "Content-Type": metadata.contentType },
      stream: end < start ? null : createReadStream(this.paths(key).blobPath, { start, end }),
    };
  }

  async hardDelete(key: string): Promise<VideoDeleteResult> {
    const { blobPath, metadataPath } = this.paths(key);
    const blobDeleted = await unlinkIfPresent(blobPath);
    const metadataDeleted = await unlinkIfPresent(metadataPath);
    return { key, deleted: blobDeleted || metadataDeleted };
  }

  private expiry(ttlSeconds: number | undefined): number {
    return Date.now() + grantTtlSeconds(ttlSeconds, 900) * 1000;
  }

  private signature(payload: string): Buffer {
    return createHmac("sha256", this.signingSecret).update(payload).digest();
  }

  private signGrant(claims: LocalVideoGrantClaims, headers: VideoStorageGrant["headers"]): VideoStorageGrant {
    const url = new URL(this.baseUrl);
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    url.searchParams.set("grant", payload);
    url.searchParams.set("signature", this.signature(payload).toString("hex"));
    return { key: claims.key, url: url.href, method: claims.method, expiresAt: new Date(claims.expiresAt).toISOString(), headers };
  }

  private paths(key: string): { blobPath: string; metadataPath: string } {
    assertSafeStorageKey(key);
    const name = createHash("sha256").update(key).digest("hex");
    const blobPath = resolve(this.rootDir, name + ".video");
    if (dirname(blobPath) !== this.rootDir) {
      throw new IntegrationError({
        code: "invalid_storage_key", provider: "local-media", userMessage: "The video storage key is invalid.",
      });
    }
    return { blobPath, metadataPath: blobPath + ".json" };
  }
}
