import { createHash, createHmac } from "node:crypto";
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
import { assertAllowedVideoMimeType, assertSafeStorageKey, validateVideoSize } from "./validation.js";

export interface S3VideoStorageOptions {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  allowInsecureLocalEndpoint?: boolean;
  fetch?: typeof fetch;
  retry?: Omit<RetryOptions, "provider">;
}

const provider = "s3-media";
const algorithm = "AWS4-HMAC-SHA256";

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

export class S3VideoStorageAdapter implements VideoStorageAdapter {
  private readonly endpoint: URL;
  private readonly request: typeof fetch;

  constructor(private readonly options: S3VideoStorageOptions) {
    const endpoint = new URL(options.endpoint);
    if ((endpoint.protocol !== "https:" && !(endpoint.protocol === "http:" && options.allowInsecureLocalEndpoint)) ||
        endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
      throw new TypeError("S3 video storage requires an HTTPS endpoint without credentials, query, or fragment");
    }
    if (!/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(options.bucket) || options.bucket.includes("..")) {
      throw new TypeError("Invalid S3 bucket name");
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

  async createPresignedPlayback(key: string, { ttlSeconds, contentType }: VideoPlaybackOptions = {}): Promise<VideoStorageGrant> {
    const query: Record<string, string> = { "response-cache-control": "private, no-store" };
    if (contentType !== undefined) {
      assertAllowedVideoMimeType(contentType);
      query["response-content-type"] = contentType;
    }
    return this.presign("GET", key, ttlSeconds, {}, query);
  }

  async headObject(key: string): Promise<VideoObjectMetadata | null> {
    const response = await this.send("HEAD", key);
    if (response.status === 404) return null;
    const length = response.headers.get("content-length");
    const sizeBytes = Number(length);
    const contentType = response.headers.get("content-type");
    if (!length || !/^\d+$/.test(length) || !Number.isSafeInteger(sizeBytes) || !contentType) {
      throw s3Error("invalid_video_metadata");
    }
    return { key, sizeBytes, contentType };
  }

  async hardDelete(key: string): Promise<VideoDeleteResult> {
    // S3 returns 204 even if the object never existed.
    if ((await this.send("HEAD", key)).status === 404) return { key, deleted: false };
    const response = await this.send("DELETE", key);
    return { key, deleted: response.status !== 404 };
  }

  private objectUrl(key: string): URL {
    assertSafeStorageKey(key);
    const url = new URL(this.endpoint);
    url.pathname = `${url.pathname.replace(/\/$/, "")}/${this.options.bucket}/${key.split("/").map(encode).join("/")}`;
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
    const expires = grantTtlSeconds(ttlSeconds, 604800);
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

  private async send(method: "HEAD" | "DELETE", key: string): Promise<Response> {
    const url = this.objectUrl(key);
    return withRetryAndTimeout(async (signal) => {
      const context = this.signingContext(new Date());
      const payloadHash = sha256("");
      const headers: Record<string, string> = {
        "x-amz-date": context.timestamp,
        "x-amz-content-sha256": payloadHash,
      };
      if (this.options.sessionToken) headers["x-amz-security-token"] = this.options.sessionToken;
      const canonical = this.canonicalHeaders(url, headers);
      const signature = this.signature(method, url, "", canonical, payloadHash, context);
      headers.authorization = `${algorithm} Credential=${this.options.accessKeyId}/${context.scope}, SignedHeaders=${canonical.names}, Signature=${signature}`;

      let response: Response;
      try {
        response = await this.request(url, { method, headers, signal, redirect: "manual" });
      } catch (error) {
        throw s3Error("video_storage_network_error", true, error);
      }
      if (response.ok || response.status === 404) return response;
      const retryable = response.status === 429 || response.status >= 500;
      await response.body?.cancel();
      throw s3Error("video_storage_request_failed", retryable);
    }, { retryOnTimeout: true, ...this.options.retry, provider });
  }
}
