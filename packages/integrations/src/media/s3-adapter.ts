import { createHash, createHmac } from "node:crypto";
import { isIP } from "node:net";
import { IntegrationError, withRetryAndTimeout, type RetryOptions } from "../resilience.js";
import { grantTtlSeconds } from "./expiry.js";
import type {
  VideoDeleteResult,
  VideoObjectMetadata,
  VideoPlaybackOptions,
  VideoStorageAdapter,
  VideoStorageGrant,
  VideoUploadOptions,
} from "./types.js";
import { assertAllowedVideoMimeType, assertSafeStorageKey, validateVideoMagicBytes, validateVideoSize, VIDEO_HEADER_BYTES } from "./validation.js";

export interface S3VideoStorageOptions {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  sessionExpiresAt?: Date | string | number;
  allowInsecureLocalEndpoint?: boolean;
  fetch?: typeof fetch;
  retry?: Omit<RetryOptions, "provider">;
}

const provider = "s3-media";
const algorithm = "AWS4-HMAC-SHA256";

function isNonPublicIp(hostname: string): boolean {
  const address = hostname.replace(/^\[|\]$/g, "");
  const family = isIP(address);
  if (family === 6) {
    const first = Number.parseInt(address.split(":")[0] ?? "", 16);
    return !(first >= 0x2000 && first <= 0x3fff) || first === 0x2002 ||
      /^2001:(?:0?:|db8:|[12]:)/.test(address) || /^3fff:/.test(address);
  }
  if (family !== 4) return false;
  const [a = 0, b = 0, c = 0] = address.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113);
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function hmac(key: string | Buffer, value: string): Buffer {
  return createHmac("sha256", key).update(value).digest();
}

function encode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function canonicalQuery(query: Record<string, string>): string {
  return Object.entries(query).map(([key, value]) => `${encode(key)}=${encode(value)}`).sort().join("&");
}

function s3Error(code: string, retryable = false, cause?: unknown): IntegrationError {
  return new IntegrationError({
    code, provider, retryable, cause, userMessage: "Video storage could not complete the request.",
  });
}

export class MediaStorageError extends IntegrationError {
  override readonly name = "MediaStorageError";
}

function invalidVersions(): MediaStorageError {
  return new MediaStorageError({
    code: "invalid_video_versions", provider, userMessage: "Video storage could not complete the request.",
  });
}

interface VersionXmlNode {
  name: string;
  text: string;
  children: VersionXmlNode[];
}

function parseVersionXml(xml: string): VersionXmlNode {
  if (/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u.test(xml)) throw invalidVersions();
  const document: VersionXmlNode = { name: "", text: "", children: [] };
  const stack = [document];
  const body = xml.trim().replace(/^<\?xml\s+version=(?:"1\.0"|'1\.0')(?:\s+encoding=(?:"UTF-8"|'UTF-8'))?\s*\?>/i, "");
  for (const [token] of body.matchAll(/<[^<>]*>|[^<]+|</g)) {
    const parent = stack.at(-1)!;
    if (!token.startsWith("<")) {
      if (/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[\da-fA-F]+;)|\]\]>/.test(token)) throw invalidVersions();
      parent.text += token.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/g, (_, entity: string) => {
        if (!entity.startsWith("#")) {
          return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[entity]!;
        }
        const code = entity.startsWith("#x") ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
        if (!(code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 0xd7ff) ||
            (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff))) {
          throw invalidVersions();
        }
        return String.fromCodePoint(code);
      });
      continue;
    }
    const close = /^<\/([A-Za-z][\w.-]*)\s*>$/.exec(token);
    if (close) {
      if (parent.name !== close[1] || (parent.children.length && parent.text.trim())) throw invalidVersions();
      stack.pop();
      continue;
    }
    const open = /^<([A-Za-z][\w.-]*)(\s+xmlns=(?:"[^"]*"|'[^']*'))?\s*(\/?)>$/.exec(token);
    if (!open || open[1] === "Error" || (open[2] && parent !== document) ||
        ((open[1] === "Version" || open[1] === "DeleteMarker") && parent.name !== "ListVersionsResult")) {
      throw invalidVersions();
    }
    const child = { name: open[1]!, text: "", children: [] };
    parent.children.push(child);
    if (!open[3]) stack.push(child);
  }
  const [root] = document.children;
  if (stack.length !== 1 || document.text.trim() || document.children.length !== 1 ||
      root?.name !== "ListVersionsResult" || root.text.trim()) throw invalidVersions();
  return root;
}

function xmlValue(node: VersionXmlNode, name: string): string | undefined {
  const fields = node.children.filter((child) => child.name === name);
  if (fields.length > 1 || fields[0]?.children.length) throw invalidVersions();
  return fields[0]?.text;
}

export class S3VideoStorageAdapter implements VideoStorageAdapter {
  private readonly endpoint: URL;
  private readonly request: typeof fetch;

  constructor(private readonly options: S3VideoStorageOptions) {
    const endpoint = new URL(options.endpoint);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname);
    const localEndpoint = loopback && options.allowInsecureLocalEndpoint === true;
    if ((endpoint.protocol !== "https:" && !(endpoint.protocol === "http:" && localEndpoint)) ||
        endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
      throw new TypeError("S3 video storage requires an HTTPS endpoint without credentials, query, or fragment");
    }
    if (!localEndpoint && (/(^|\.)localhost\.?$/.test(endpoint.hostname) || isNonPublicIp(endpoint.hostname))) {
      throw new TypeError("S3 video storage requires a public endpoint or an explicitly enabled loopback endpoint");
    }
    if (options.bucket.length < 3 || options.bucket.length > 63 ||
        !/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(options.bucket) || options.bucket.includes("..")) {
      throw new TypeError("Invalid S3 bucket name");
    }
    if (!options.accessKeyId.trim() || !options.secretAccessKey.trim() || !/^[a-z0-9-]+$/.test(options.region)) {
      throw new TypeError("Invalid S3 credentials or region");
    }
    this.endpoint = endpoint;
    this.request = options.fetch ?? globalThis.fetch;
  }

  async createPresignedUpload(key: string, { contentType, sizeBytes, ttlSeconds }: VideoUploadOptions): Promise<VideoStorageGrant> {
    assertAllowedVideoMimeType(contentType);
    validateVideoSize(sizeBytes);
    return this.presign("PUT", key, ttlSeconds, {
      "Content-Type": contentType,
      "Content-Length": String(sizeBytes),
    });
  }

  async createPresignedPlayback(
    key: string, { ttlSeconds, contentType = "video/mp4", versionId, etag }: VideoPlaybackOptions = {},
  ): Promise<VideoStorageGrant> {
    assertAllowedVideoMimeType(contentType);
    const headers: VideoStorageGrant["headers"] = etag !== undefined ? { "If-Match": etag } : {};
    return this.presign("GET", key, ttlSeconds, headers, {
      "response-cache-control": "private, no-store",
      "response-content-type": contentType,
      "response-content-disposition": "inline",
      ...(versionId ? { versionId } : {}),
    });
  }

  async headObject(key: string): Promise<VideoObjectMetadata | null> {
    const response = await this.send("HEAD", this.objectUrl(key));
    if (response.status === 404) return null;
    const length = response.headers.get("content-length");
    const sizeBytes = Number(length);
    const contentType = response.headers.get("content-type");
    if (!length || !/^\d+$/.test(length) || !Number.isSafeInteger(sizeBytes) || !contentType) {
      throw s3Error("invalid_video_metadata");
    }
    return { key, sizeBytes, contentType, ...this.objectIdentity(response) };
  }

  async verifyUpload(key: string, { contentType, maxBytes }: { contentType: VideoUploadOptions["contentType"]; maxBytes?: number }): Promise<VideoObjectMetadata> {
    assertAllowedVideoMimeType(contentType);
    return this.send("GET", this.objectUrl(key), {}, async (response) => {
      if (response.status === 404) throw s3Error("video_not_found");
      const range = /^bytes 0-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") ?? "");
      const total = response.status === 206 ? range?.[2] : response.status === 200 ? response.headers.get("content-length") : null;
      const sizeBytes = total && /^\d+$/.test(total) ? Number(total) : NaN;
      validateVideoSize(sizeBytes, maxBytes);
      const length = Math.min(sizeBytes, VIDEO_HEADER_BYTES);
      if (response.status === 206 && Number(range?.[1]) !== length - 1) throw s3Error("invalid_video_metadata");
      const { etag, versionId } = this.objectIdentity(response);
      if (!etag) throw s3Error("invalid_video_metadata");
      if (!versionId || versionId === "null") throw s3Error("video_version_required");

      const header = Buffer.alloc(length);
      const reader = response.body?.getReader();
      if (!reader) throw s3Error("invalid_video_metadata");
      let offset = 0;
      try {
        while (offset < length) {
          const { done, value } = await reader.read();
          if (done) throw s3Error("invalid_video_metadata");
          const chunk = value.subarray(0, length - offset);
          header.set(chunk, offset);
          offset += chunk.byteLength;
        }
        validateVideoMagicBytes(header, contentType);
      } finally {
        await reader.cancel();
        reader.releaseLock();
      }
      return { key, contentType, sizeBytes, etag, versionId };
    }, { range: `bytes=0-${VIDEO_HEADER_BYTES - 1}` });
  }

  private objectIdentity(response: Response): Pick<VideoObjectMetadata, "etag" | "versionId"> {
    const etag = response.headers.get("etag");
    const versionId = response.headers.get("x-amz-version-id");
    return { ...(etag ? { etag } : {}), ...(versionId ? { versionId } : {}) };
  }

  async hardDelete(key: string): Promise<VideoDeleteResult> {
    const head = await this.send("HEAD", this.objectUrl(key));
    const versionId = head.headers.get("x-amz-version-id");
    if ((versionId && versionId !== "null") || head.headers.get("x-amz-delete-marker") === "true") {
      return this.deleteVersions(key);
    }
    // S3 returns 204 even if the object never existed.
    if (head.status === 404) return { key, deleted: false };
    const response = await this.send("DELETE", this.objectUrl(key));
    if (response.headers.get("x-amz-delete-marker") === "true") return this.deleteVersions(key);
    return { key, deleted: response.status !== 404 };
  }

  private async deleteVersions(key: string): Promise<VideoDeleteResult> {
    const versions = new Set<string>();
    const deleteMarkers = new Set<string>();
    const latest = new Set<string>();
    const query: Record<string, string> = { versions: "", prefix: key };
    const seenCursors = new Set<string>();
    for (;;) {
      const xml = await this.send("GET", this.bucketUrl(), query, async (response) => {
        if (!response.ok) throw s3Error("video_storage_request_failed");
        return response.text();
      });
      const listing = parseVersionXml(xml);
      for (const entry of listing.children) {
        if (entry.name !== "Version" && entry.name !== "DeleteMarker") continue;
        const entryKey = xmlValue(entry, "Key");
        const versionId = xmlValue(entry, "VersionId");
        const isLatest = xmlValue(entry, "IsLatest");
        if (!entryKey || !versionId || (isLatest !== "true" && isLatest !== "false")) throw invalidVersions();
        if (entryKey !== key) continue;
        if (isLatest === "true") latest.add(versionId);
        else (entry.name === "Version" ? versions : deleteMarkers).add(versionId);
      }
      const truncated = xmlValue(listing, "IsTruncated");
      if (truncated === "false") break;
      const nextKey = xmlValue(listing, "NextKeyMarker");
      const nextVersion = xmlValue(listing, "NextVersionIdMarker");
      if (truncated !== "true" || !nextKey || !nextVersion) throw invalidVersions();
      const cursor = JSON.stringify([nextKey, nextVersion]);
      if (seenCursors.has(cursor)) throw invalidVersions();
      seenCursors.add(cursor);
      query["key-marker"] = nextKey;
      query["version-id-marker"] = nextVersion;
    }
    let deleted = false;
    for (const versionId of [...versions, ...deleteMarkers, ...latest]) {
      const response = await this.send("DELETE", this.objectUrl(key), { versionId });
      if (response.status !== 404) deleted = true;
    }
    return { key, deleted };
  }

  private bucketUrl(): URL {
    const url = new URL(this.endpoint);
    url.pathname = `${url.pathname.replace(/\/$/, "")}/${this.options.bucket}`;
    return url;
  }

  private objectUrl(key: string): URL {
    assertSafeStorageKey(key);
    const url = this.bucketUrl();
    url.pathname += "/" + key.split("/").map(encode).join("/");
    return url;
  }

  private signingContext(now: Date) {
    const timestamp = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const date = timestamp.slice(0, 8);
    const scope = `${date}/${this.options.region}/s3/aws4_request`;
    const signingKey = hmac(hmac(hmac(hmac("AWS4" + this.options.secretAccessKey, date), this.options.region), "s3"), "aws4_request");
    return { timestamp, scope, signingKey };
  }

  private canonicalHeaders(url: URL, headers: Record<string, string>) {
    const entries: [string, string][] = Object.entries({ ...headers, host: url.host })
      .map(([key, value]): [string, string] => [key.toLowerCase(), value.trim().replace(/\s+/g, " ")]);
    entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return {
      names: entries.map(([key]) => key).join(";"),
      lines: entries.map(([key, value]) => `${key}:${value}\n`).join(""),
    };
  }

  private signature(
    method: string, url: URL, query: string, headers: ReturnType<S3VideoStorageAdapter["canonicalHeaders"]>,
    payloadHash: string, { timestamp, scope, signingKey }: ReturnType<S3VideoStorageAdapter["signingContext"]>,
  ): string {
    const request = [method, url.pathname, query, headers.lines, headers.names, payloadHash].join("\n");
    return hmac(signingKey, [algorithm, timestamp, scope, sha256(request)].join("\n")).toString("hex");
  }

  private presign(
    method: VideoStorageGrant["method"], key: string, ttlSeconds: number | undefined,
    headers: VideoStorageGrant["headers"], responseQuery: Record<string, string> = {},
  ): VideoStorageGrant {
    const url = this.objectUrl(key);
    const now = new Date();
    const context = this.signingContext(now);
    let expires = grantTtlSeconds(ttlSeconds, 900);
    const sessionExpiry = this.options.sessionExpiresAt;
    if (sessionExpiry !== undefined) {
      const expiresAtMs = typeof sessionExpiry === "number" ? sessionExpiry
        : typeof sessionExpiry === "string" ? Date.parse(sessionExpiry) : sessionExpiry.getTime();
      const remainingSeconds = Math.floor((expiresAtMs - now.getTime()) / 1000);
      if (!Number.isFinite(remainingSeconds) || remainingSeconds <= 0) {
        throw new IntegrationError({
          code: "session_expired", provider, userMessage: "The video storage session is expired or invalid.",
        });
      }
      expires = Math.min(expires, remainingSeconds);
    }
    const canonical = this.canonicalHeaders(url, headers);
    const query: Record<string, string> = {
      ...responseQuery,
      "X-Amz-Algorithm": algorithm,
      "X-Amz-Credential": `${this.options.accessKeyId}/${context.scope}`,
      "X-Amz-Date": context.timestamp,
      "X-Amz-Expires": String(expires),
      "X-Amz-SignedHeaders": canonical.names,
    };
    if (this.options.sessionToken) query["X-Amz-Security-Token"] = this.options.sessionToken;
    const unsignedQuery = canonicalQuery(query);
    url.search = canonicalQuery({
      ...query,
      "X-Amz-Signature": this.signature(method, url, unsignedQuery, canonical, "UNSIGNED-PAYLOAD", context),
    });
    return { key, url: url.href, method, expiresAt: new Date(Math.floor(now.getTime() / 1000) * 1000 + expires * 1000).toISOString(), headers };
  }

  private async send(method: "HEAD" | "DELETE", url: URL, query?: Record<string, string>): Promise<Response>;
  private async send<T>(method: "GET", url: URL, query: Record<string, string>, consume: (response: Response) => Promise<T>, extraHeaders?: Record<string, string>): Promise<T>;
  private async send<T>(
    method: "HEAD" | "GET" | "DELETE", url: URL, query: Record<string, string> = {},
    consume?: (response: Response) => Promise<T>, extraHeaders?: Record<string, string>,
  ): Promise<Response | T> {
    const encodedQuery = canonicalQuery(query);
    url.search = encodedQuery;
    return withRetryAndTimeout(async (signal) => {
      const context = this.signingContext(new Date());
      const payloadHash = sha256("");
      const headers: Record<string, string> = {
        ...extraHeaders,
        "x-amz-date": context.timestamp,
        "x-amz-content-sha256": payloadHash,
      };
      if (this.options.sessionToken) headers["x-amz-security-token"] = this.options.sessionToken;
      const canonical = this.canonicalHeaders(url, headers);
      const signature = this.signature(method, url, encodedQuery, canonical, payloadHash, context);
      headers.authorization = `${algorithm} Credential=${this.options.accessKeyId}/${context.scope}, SignedHeaders=${canonical.names}, Signature=${signature}`;

      let response: Response;
      try {
        response = await this.request(url, { method, headers, signal, redirect: "manual" });
      } catch (error) {
        throw s3Error("video_storage_network_error", true, error);
      }
      if (response.ok || response.status === 404) {
        try {
          return consume ? await consume(response) : response;
        } catch (error) {
          if (error instanceof IntegrationError) throw error;
          throw s3Error("video_storage_network_error", true, error);
        } finally {
          if (!response.bodyUsed) await response.body?.cancel();
        }
      }
      const retryable = response.status === 429 || response.status >= 500;
      await response.body?.cancel();
      throw s3Error("video_storage_request_failed", retryable);
    }, { retryOnTimeout: true, ...this.options.retry, provider });
  }
}
