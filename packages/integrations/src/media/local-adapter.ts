import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, unlink, writeFile, type FileHandle } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { Readable } from "node:stream";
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
import { assertAllowedVideoMimeType, assertSafeStorageKey, validateVideoMagicBytes, validateVideoSize, VIDEO_HEADER_BYTES } from "./validation.js";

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
  | { method: "GET"; etag: string }
);

interface LocalSidecar {
  blobName: string;
  contentType: AllowedVideoMimeType;
  sizeBytes: number;
  etag: string;
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

function invalidStorageFile(code = "invalid_storage_file"): IntegrationError {
  return new IntegrationError({
    code, provider: "local-media", userMessage: "The video storage file is invalid.",
  });
}

async function assertNotSymlink(path: string): Promise<void> {
  if ((await lstat(path)).isSymbolicLink()) {
    throw invalidStorageFile("ELOOP");
  }
}

async function unlinkIfPresent(path: string): Promise<boolean> {
  try {
    await assertNotSymlink(path);
    await unlink(path);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

async function openStorageFile(path: string): Promise<FileHandle> {
  await assertNotSymlink(path);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) {
      throw invalidStorageFile();
    }
    return file;
  } catch (error) {
    await file.close();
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
  private readonly mutations = new Map<string, Promise<unknown>>();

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

  async createPresignedPlayback(key: string, { ttlSeconds, etag }: VideoPlaybackOptions = {}): Promise<VideoStorageGrant> {
    assertSafeStorageKey(key);
    if (!etag?.trim()) {
      throw new IntegrationError({
        code: "video_etag_required", provider: "local-media", userMessage: "A verified video ETag is required for playback.",
      });
    }
    return this.signGrant({ key, method: "GET", expiresAt: this.expiry(ttlSeconds), etag }, {});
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
    if (claims.method !== method || claims.expiresAt <= Date.now() ||
        (claims.method === "GET" && !claims.etag?.trim())) throw invalidGrant();
    return claims;
  }

  async writeUpload(key: string, data: Uint8Array, { contentType, maxBytes }: LocalVideoWriteOptions): Promise<VideoObjectMetadata> {
    validateVideoSize(data.byteLength, maxBytes);
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    assertAllowedVideoMimeType(contentType);
    return this.commitUpload(key, contentType, async (path) => {
      await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
      const file = await openStorageFile(path);
      try {
        const hash = createHash("sha256");
        const header = Buffer.alloc(Math.min(bytes.byteLength, VIDEO_HEADER_BYTES));
        let headerBytes = 0;
        for await (const chunk of file.createReadStream({ autoClose: false })) {
          hash.update(chunk);
          if (headerBytes < header.length) headerBytes += chunk.copy(header, headerBytes);
        }
        validateVideoMagicBytes(header.subarray(0, headerBytes), contentType);
        return { sizeBytes: bytes.byteLength, etag: hash.digest("hex") };
      } finally {
        await file.close();
      }
    });
  }

  async writeUploadStream(
    key: string, stream: Readable | AsyncIterable<Uint8Array>, { contentType, maxBytes }: LocalVideoWriteOptions,
  ): Promise<VideoObjectMetadata> {
    assertAllowedVideoMimeType(contentType);
    return this.commitUpload(key, contentType, async (path) => {
      let sizeBytes = 0;
      let headerBytes = 0;
      const header = Buffer.alloc(VIDEO_HEADER_BYTES);
      const hash = createHash("sha256");
      const file = await open(path, "wx", 0o600);
      try {
        for await (const chunk of stream) {
          if (!(chunk instanceof Uint8Array)) {
            throw new TypeError("Video upload streams must yield bytes");
          }
          if (chunk.byteLength === 0) continue;
          sizeBytes += chunk.byteLength;
          validateVideoSize(sizeBytes, maxBytes);
          let offset = 0;
          while (offset < chunk.byteLength) {
            const { bytesWritten } = await file.write(chunk, offset, chunk.byteLength - offset);
            if (!bytesWritten) throw new Error("Could not write video upload bytes");
            offset += bytesWritten;
          }
          hash.update(chunk);
          if (headerBytes < header.length) {
            headerBytes += Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).copy(header, headerBytes);
            if (headerBytes === header.length) validateVideoMagicBytes(header, contentType);
          }
        }
        validateVideoSize(sizeBytes, maxBytes);
        if (headerBytes < header.length) validateVideoMagicBytes(header.subarray(0, headerBytes), contentType);
      } finally {
        await file.close();
      }
      return { sizeBytes, etag: hash.digest("hex") };
    });
  }

  private async commitUpload(
    key: string, contentType: AllowedVideoMimeType,
    writeBlob: (path: string) => Promise<Pick<LocalSidecar, "sizeBytes" | "etag">>,
  ): Promise<VideoObjectMetadata> {
    assertSafeStorageKey(key);
    const root = await this.storageRoot(true);
    const { prefix, metadataPath } = this.paths(key, root);
    const id = randomUUID();
    const blobName = `${prefix}.${id}.video`;
    const blobPath = resolve(root, blobName);
    const tempBlob = blobPath + ".tmp";
    const tempMetadata = metadataPath + `.${id}.tmp`;
    let blobRenamed = false;
    let published = false;
    try {
      const info = await writeBlob(tempBlob);
      const sidecar: LocalSidecar = { blobName, contentType, ...info };
      await writeFile(tempMetadata, JSON.stringify(sidecar), { flag: "wx", mode: 0o600 });
      await this.mutate(key, async () => {
        const previous = await this.readSidecar(key, root, false);
        const previousPath = previous ? resolve(root, previous.blobName) : undefined;
        if (previousPath) {
          await assertNotSymlink(previousPath).catch((error: unknown) => {
            if (!isMissing(error)) throw error;
          });
        }
        await rename(tempBlob, blobPath);
        blobRenamed = true;
        await rename(tempMetadata, metadataPath);
        published = true;
        if (previousPath) await unlinkIfPresent(previousPath);
      });
      return { key, contentType, ...info };
    } finally {
      await Promise.all([
        unlinkIfPresent(tempBlob), unlinkIfPresent(tempMetadata),
        ...(blobRenamed && !published ? [unlinkIfPresent(blobPath)] : []),
      ]);
    }
  }

  private async mutate<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.mutations.get(key);
    const next = previous ? previous.catch(() => {}).then(run) : run();
    this.mutations.set(key, next);
    try {
      return await next;
    } finally {
      if (this.mutations.get(key) === next) this.mutations.delete(key);
    }
  }

  private async readSidecar(key: string, root: string, validateMetadata = true): Promise<LocalSidecar | null> {
    const { prefix, metadataPath } = this.paths(key, root);
    try {
      const sidecar = await openStorageFile(metadataPath);
      try {
        const parsed = JSON.parse(await sidecar.readFile("utf8")) as LocalSidecar | null;
        if (!parsed || typeof parsed.blobName !== "string" ||
            !new RegExp(`^${prefix}\\.[a-f0-9-]{36}\\.video$`).test(parsed.blobName)) {
          throw new IntegrationError({
            code: "invalid_video_metadata", provider: "local-media", userMessage: "The video metadata is invalid.",
          });
        }
        if (validateMetadata) {
          assertAllowedVideoMimeType(parsed.contentType);
          if (typeof parsed.etag !== "string" || !/^[a-f0-9]{64}$/.test(parsed.etag)) {
            throw new IntegrationError({
              code: "invalid_video_metadata", provider: "local-media", userMessage: "The video metadata is invalid.",
            });
          }
        }
        return parsed;
      } finally {
        await sidecar.close();
      }
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  private async openObject(key: string): Promise<{ metadata: VideoObjectMetadata; file: FileHandle } | null> {
    assertSafeStorageKey(key);
    return this.mutate(key, async () => {
      const root = await this.storageRoot();
      if (!root) return null;
      const sidecar = await this.readSidecar(key, root);
      if (!sidecar) return null;
      const { blobName, contentType, etag, sizeBytes } = sidecar;
      const file = await openStorageFile(resolve(root, blobName));
      try {
        if ((await file.stat()).size !== sizeBytes) {
          throw new IntegrationError({
            code: "invalid_video_metadata", provider: "local-media", userMessage: "The video metadata is invalid.",
          });
        }
        return { metadata: { key, contentType, etag, sizeBytes }, file };
      } catch (error) {
        await file.close();
        throw error;
      }
    });
  }

  async headObject(key: string): Promise<VideoObjectMetadata | null> {
    const object = await this.openObject(key);
    if (!object) return null;
    await object.file.close();
    return object.metadata;
  }

  async verifyUpload(key: string, { contentType, maxBytes }: LocalVideoWriteOptions): Promise<VideoObjectMetadata> {
    const object = await this.openObject(key);
    if (!object) throw this.notFound();
    const { metadata, file } = object;
    try {
      validateVideoSize(metadata.sizeBytes, maxBytes);
      const header = Buffer.alloc(Math.min(metadata.sizeBytes, VIDEO_HEADER_BYTES));
      let offset = 0;
      while (offset < header.length) {
        const { bytesRead } = await file.read(header, offset, header.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      validateVideoMagicBytes(header.subarray(0, offset), contentType);
      assertAllowedVideoMimeType(metadata.contentType === contentType ? contentType : "");
      return metadata;
    } finally {
      await file.close();
    }
  }

  private notFound(): IntegrationError {
    return new IntegrationError({
      code: "video_not_found", provider: "local-media", userMessage: "The video could not be found.",
    });
  }

  async openRangeStream(key: string, rangeHeader?: string, { etag }: { etag?: string } = {}): Promise<VideoRangeStream> {
    const object = await this.openObject(key);
    if (!object) throw this.notFound();
    const { metadata, file } = object;
    try {
      if (etag !== undefined && etag !== metadata.etag) {
        throw new IntegrationError({
          code: "video_version_mismatch", provider: "local-media", userMessage: "The video does not match the requested version.",
        });
      }
      const { status, headers, start, end } = parseHttpRange(rangeHeader, metadata.sizeBytes);
      const stream = end < start ? null : file.createReadStream({ start, end });
      if (!stream) await file.close();
      return { status, headers: { ...headers, "Content-Type": metadata.contentType }, stream };
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  async hardDelete(key: string): Promise<VideoDeleteResult> {
    assertSafeStorageKey(key);
    return this.mutate(key, async () => {
      const root = await this.storageRoot();
      if (!root) return { key, deleted: false };
      const { prefix, metadataPath } = this.paths(key, root);
      await assertNotSymlink(metadataPath).catch((error: unknown) => {
        if (!isMissing(error)) throw error;
      });
      let deleted = false;
      for (const name of await readdir(root)) {
        if (name === `${prefix}.video` || (name.startsWith(`${prefix}.`) && name.endsWith(".video"))) {
          if (await unlinkIfPresent(resolve(root, name))) deleted = true;
        }
      }
      if (await unlinkIfPresent(metadataPath)) deleted = true;
      return { key, deleted };
    });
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

  private async storageRoot(create: true): Promise<string>;
  private async storageRoot(): Promise<string | null>;
  private async storageRoot(create = false): Promise<string | null> {
    try {
      if (create) await mkdir(this.rootDir, { recursive: true, mode: 0o700 });
      await assertNotSymlink(this.rootDir);
      return await realpath(this.rootDir);
    } catch (error) {
      if (!create && isMissing(error)) return null;
      throw error;
    }
  }

  private paths(key: string, root: string): { prefix: string; metadataPath: string } {
    const name = createHash("sha256").update(key).digest("hex");
    const metadataPath = resolve(root, name + ".video.json");
    if (dirname(metadataPath) !== root) {
      throw new IntegrationError({
        code: "invalid_storage_key", provider: "local-media", userMessage: "The video storage key is invalid.",
      });
    }
    return { prefix: name, metadataPath };
  }
}
