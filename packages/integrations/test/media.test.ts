import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertSafeStorageKey,
  LocalVideoStorageAdapter,
  MAX_VIDEO_BYTES,
  parseHttpRange,
  S3VideoStorageAdapter,
  validateVideoMagicBytes,
  validateVideoSize,
  type S3VideoStorageOptions,
} from "../src/index.js";

function ftyp(major: string, compatible = ""): Buffer {
  const brands = Buffer.from(major + "\0\0\0\0" + compatible, "latin1");
  const box = Buffer.alloc(8 + brands.length);
  box.writeUInt32BE(box.length);
  box.write("ftyp", 4);
  brands.copy(box, 8);
  return box;
}

const mp4 = Buffer.concat([ftyp("mp42", "isom"), Buffer.from("video payload")]);
const quicktime = ftyp("qt  ");
const webm = Buffer.from("1a45dfa39f42868101", "hex");

afterEach(() => vi.useRealTimers());

describe("video validation", () => {
  it.each([
    [mp4, "video/mp4"],
    [ftyp("xxxx", "mp42"), "video/mp4"],
    [quicktime, "video/quicktime"],
    [webm, "video/webm"],
  ] as const)("accepts supported signatures (%s, %s)", (bytes, type) => {
    expect(() => validateVideoMagicBytes(bytes, type)).not.toThrow();
  });

  it.each([
    [Buffer.alloc(0), "video/mp4"],
    [mp4.subarray(0, 16), "video/mp4"],
    [ftyp("heic", "mif1"), "video/mp4"],
    [Buffer.from("89504e470d0a1a0a", "hex"), "video/mp4"],
    [Buffer.from("<html>fake upload</html>"), "video/webm"],
    [Buffer.from("plain text content"), "video/quicktime"],
    [webm.subarray(0, 3), "video/webm"],
    [mp4, "video/quicktime"],
    [quicktime, "video/mp4"],
    [webm, "video/mp4"],
    [mp4, "image/png"],
  ] as const)("rejects invalid or mismatched signatures (%s, %s)", (bytes, type) => {
    expect(() => validateVideoMagicBytes(bytes, type)).toThrow(expect.objectContaining({ code: "invalid_video_format" }));
  });

  it("enforces integer sizes, a default limit, and explicit limits", () => {
    expect(() => validateVideoSize(MAX_VIDEO_BYTES)).not.toThrow();
    expect(() => validateVideoSize(24, 24)).not.toThrow();
    for (const size of [0, -1, 1.5, NaN, Infinity]) {
      expect(() => validateVideoSize(size)).toThrow(expect.objectContaining({ code: "invalid_video_size" }));
    }
    for (const [size, max] of [[MAX_VIDEO_BYTES + 1, undefined], [25, 24]] as const) {
      expect(() => validateVideoSize(size, max)).toThrow(expect.objectContaining({ code: "video_too_large" }));
    }
  });

  it("accepts scoped keys but rejects traversal and control characters", () => {
    expect(() => assertSafeStorageKey("renders/user/clip..original.mp4")).not.toThrow();
    for (const key of ["", "/absolute", "../clip", "owner/../clip", "owner/./clip", "owner\\clip", "nul\0", "x\ny", "x\x7f"]) {
      expect(() => assertSafeStorageKey(key)).toThrow(expect.objectContaining({ code: "invalid_storage_key" }));
    }
  });
});

describe("HTTP video ranges", () => {
  it.each([
    [undefined, 200, 0, 9, 10, undefined],
    ["bytes=2-5", 206, 2, 5, 4, "bytes 2-5/10"],
    ["bytes=7-", 206, 7, 9, 3, "bytes 7-9/10"],
    ["bytes=-2", 206, 8, 9, 2, "bytes 8-9/10"],
    ["bytes=8-1000", 206, 8, 9, 2, "bytes 8-9/10"],
    ["bytes=-1000", 206, 0, 9, 10, "bytes 0-9/10"],
  ] as const)("parses range %s", (range, status, start, end, contentLength, contentRange) => {
    const result = parseHttpRange(range, 10);
    expect(result).toMatchObject({ status, start, end, contentLength });
    expect(result.headers).toEqual({
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      "Content-Length": String(contentLength),
      ...(contentRange ? { "Content-Range": contentRange } : {}),
    });
  });

  it("handles empty objects and rejects invalid and unsatisfiable ranges", () => {
    expect(parseHttpRange(undefined, 0)).toMatchObject({ status: 200, contentLength: 0 });
    expect(parseHttpRange("bytes=0-", 0)).toMatchObject({ status: 416, headers: { "Content-Range": "bytes */0" } });
    for (const range of ["", "bytes=10-", "bytes=5-3", "bytes=-0", "bytes=-", "items=0-1", "bytes=0-1,3-4"]) {
      expect(parseHttpRange(range, 10)).toMatchObject({
        status: 416, contentLength: 0,
        headers: { "Content-Range": "bytes */10", "Content-Length": "0", "Cache-Control": "private, no-store" },
      });
    }
  });
});

describe("local video storage", () => {
  const key = "users/user-1/clip";
  const contentType = "video/mp4";
  const baseUrl = "https://media.example.test/grant";

  it("verifies signed upload and playback claims and rejects tampering, wrong methods, and expiration", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-02-01T00:00:00Z"));
    const adapter = new LocalVideoStorageAdapter({ rootDir: tmpdir(), baseUrl, signingSecret: "local-test-fixture" });
    const upload = await adapter.createPresignedUpload(key, { contentType, sizeBytes: mp4.length, ttlSeconds: 0 });
    const playback = await adapter.createPresignedPlayback(key, { ttlSeconds: 100_000 });
    expect(upload).toMatchObject({
      method: "PUT", expiresAt: "2026-02-01T00:00:01.000Z",
      headers: { "Content-Type": contentType, "Content-Length": String(mp4.length) },
    });
    expect(playback).toMatchObject({ method: "GET", expiresAt: "2026-02-01T00:15:00.000Z" });
    expect(adapter.verifySignedGrant(upload.url, "PUT")).toMatchObject({ key, contentType, sizeBytes: mp4.length });
    expect(adapter.verifySignedGrant(playback.url, "GET")).toMatchObject({ key });

    const tampered = new URL(upload.url);
    const payload = tampered.searchParams.get("grant")!;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    tampered.searchParams.set("grant", Buffer.from(JSON.stringify({ ...claims, key: "other-key" })).toString("base64url"));
    const bad = expect.objectContaining({ code: "invalid_video_grant" });
    expect(() => adapter.verifySignedGrant(tampered, "PUT")).toThrow(bad);
    expect(() => adapter.verifySignedGrant(playback.url, "PUT")).toThrow(bad);
    expect(() => adapter.verifySignedGrant(playback.url.replace("/grant?", "/other?"), "GET")).toThrow(bad);
    vi.setSystemTime(new Date(upload.expiresAt));
    expect(() => adapter.verifySignedGrant(upload.url, "PUT")).toThrow(bad);
  });

  it("persists only validated uploads, streams exact slices, and removes blob and sidecar", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "courtside-media-"));
    try {
      const adapter = new LocalVideoStorageAdapter({ rootDir, baseUrl, signingSecret: "local-test-fixture" });
      expect(await adapter.headObject(key)).toBeNull();
      await expect(adapter.writeUpload(key, Buffer.from("<html>"), { contentType })).rejects.toMatchObject({
        code: "invalid_video_format",
      });
      await expect(adapter.writeUpload(key, mp4, { contentType, maxBytes: 1 })).rejects.toMatchObject({
        code: "video_too_large",
      });
      expect(await readdir(rootDir)).toEqual([]);
      const metadata = { key, sizeBytes: mp4.length, contentType };
      await expect(adapter.writeUpload(key, mp4, { contentType })).resolves.toEqual(metadata);
      await expect(adapter.headObject(key)).resolves.toEqual(metadata);
      await expect(adapter.writeUpload(key, webm, { contentType })).rejects.toMatchObject({ code: "invalid_video_format" });
      await expect(adapter.headObject(key)).resolves.toEqual(metadata);
      for (const [range, status, bytes] of [
        [undefined, 200, mp4],
        ["bytes=2-5", 206, mp4.subarray(2, 6)],
        ["bytes=8-", 206, mp4.subarray(8)],
        ["bytes=-3", 206, mp4.subarray(-3)],
      ] as const) {
        const result = await adapter.openRangeStream(key, range);
        expect(result).toMatchObject({ status, headers: { "Content-Type": contentType, "Content-Length": String(bytes.length) } });
        expect(await buffer(result.stream!)).toEqual(bytes);
      }
      await expect(adapter.openRangeStream(key, "bytes=1000-")).resolves.toMatchObject({ status: 416, stream: null });
      await expect(adapter.hardDelete(key)).resolves.toEqual({ key, deleted: true });
      await expect(adapter.hardDelete(key)).resolves.toEqual({ key, deleted: false });
      await expect(adapter.openRangeStream(key)).rejects.toMatchObject({ code: "video_not_found" });
      expect(await readdir(rootDir)).toEqual([]);
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it("cleans temporary files after a filesystem failure during publication", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "courtside-media-"));
    try {
      const adapter = new LocalVideoStorageAdapter({ rootDir, baseUrl, signingSecret: "local-test-fixture" });
      await adapter.writeUpload(key, mp4, { contentType });
      const sidecar = (await readdir(rootDir)).find((file) => file.endsWith(".json"))!;
      const sidecarPath = join(rootDir, sidecar);
      await rm(sidecarPath);
      await mkdir(sidecarPath);
      await expect(adapter.writeUpload(key, mp4, { contentType })).rejects.toMatchObject({ code: expect.any(String) });
      expect((await readdir(rootDir)).sort()).toEqual([sidecar.slice(0, -5), sidecar]);
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });
});

describe("S3 video storage", () => {
  const key = "users/user-1/clip + %.mp4";
  const options: S3VideoStorageOptions = {
    endpoint: "https://s3.example.test:9443",
    bucket: "video-bucket",
    region: "us-east-1",
    accessKeyId: "fixture-access-key",
    secretAccessKey: "fixture-signing-key",
    sessionToken: "fixture/token+value",
    retry: { initialBackoffMs: 1 },
  };

  it("requires HTTPS unless HTTP is explicitly allowed for a local endpoint", () => {
    const endpoint = "http://localhost:9000";
    expect(() => new S3VideoStorageAdapter({ ...options, endpoint })).toThrow(/HTTPS/);
    expect(() => new S3VideoStorageAdapter({ ...options, endpoint, allowInsecureLocalEndpoint: true })).not.toThrow();
    expect(() => new S3VideoStorageAdapter({ ...options, endpoint: "file:///video", allowInsecureLocalEndpoint: true })).toThrow(/HTTPS/);
  });

  it("signs the PUT headers and GET response settings and clamps expiration", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-02-01T20:15:12.875Z"));
    const adapter = new S3VideoStorageAdapter(options);
    const put = await adapter.createPresignedUpload(key, { contentType: "video/mp4", sizeBytes: 123, ttlSeconds: 999_999 });
    const get = await adapter.createPresignedPlayback(key, { ttlSeconds: -4, contentType: "video/mp4" });
    for (const grant of [put, get]) {
      const url = new URL(grant.url);
      expect(url.origin).toBe(options.endpoint);
      expect(url.pathname).toBe("/video-bucket/users/user-1/clip%20%2B%20%25.mp4");
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
        "X-Amz-Credential": "fixture-access-key/20260201/us-east-1/s3/aws4_request",
        "X-Amz-Date": "20260201T201512Z",
        "X-Amz-Security-Token": options.sessionToken,
        "X-Amz-Signature": expect.stringMatching(/^[0-9a-f]{64}$/),
      });
    }
    expect(put).toMatchObject({ method: "PUT", headers: { "Content-Type": "video/mp4", "Content-Length": "123" } });
    expect(Object.fromEntries(new URL(put.url).searchParams)).toMatchObject({
      "X-Amz-Expires": "604800", "X-Amz-SignedHeaders": "content-length;content-type;host",
    });
    expect(get).toMatchObject({ method: "GET", headers: {}, expiresAt: "2026-02-01T20:15:13.000Z" });
    expect(Object.fromEntries(new URL(get.url).searchParams)).toMatchObject({
      "X-Amz-Expires": "1", "X-Amz-SignedHeaders": "host",
      "response-cache-control": "private, no-store", "response-content-type": "video/mp4",
    });
    await expect(adapter.createPresignedPlayback("../clip")).rejects.toMatchObject({ code: "invalid_storage_key" });
  });

  it("signs and retries HEAD and DELETE, and reports missing objects idempotently", async () => {
    const fakeFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockRejectedValueOnce(new TypeError("simulated network failure"))
      .mockResolvedValueOnce(new Response(null, { headers: { "Content-Length": "54", "Content-Type": "video/mp4" } }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    const adapter = new S3VideoStorageAdapter({ ...options, fetch: fakeFetch });
    await expect(adapter.headObject(key)).resolves.toEqual({ key, sizeBytes: 54, contentType: "video/mp4" });
    await expect(adapter.hardDelete(key)).resolves.toEqual({ key, deleted: true });
    await expect(adapter.hardDelete(key)).resolves.toEqual({ key, deleted: false });
    await expect(adapter.hardDelete(key)).resolves.toEqual({ key, deleted: false });
    await expect(adapter.headObject(key)).resolves.toBeNull();
    await expect(adapter.headObject(key)).rejects.toMatchObject({ code: "video_storage_request_failed", retryable: false });
    expect(fakeFetch.mock.calls.map(([, init]) => init?.method)).toEqual([
      "HEAD", "HEAD", "HEAD", "HEAD", "DELETE", "DELETE", "HEAD", "HEAD", "DELETE", "HEAD", "HEAD",
    ]);
    for (const [url, init] of fakeFetch.mock.calls) {
      expect(String(url)).toBe(options.endpoint + "/video-bucket/users/user-1/clip%20%2B%20%25.mp4");
      expect(init).toMatchObject({ signal: expect.any(AbortSignal), redirect: "manual" });
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toMatch(
        /^AWS4-HMAC-SHA256 Credential=fixture-access-key\/\d{8}\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/,
      );
      expect(headers.get("x-amz-security-token")).toBe(options.sessionToken);
    }
  });

  it.each([
    new Date("2026-02-01T20:15:17.600Z"),
    "2026-02-01T20:15:17.600Z",
    Date.parse("2026-02-01T20:15:17.600Z"),
  ])("caps both grants to the credential session (%s)", async (sessionExpiresAt) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-02-01T20:15:12.875Z"));
    const adapter = new S3VideoStorageAdapter({ ...options, sessionExpiresAt });
    const upload = await adapter.createPresignedUpload(key, { contentType: "video/mp4", sizeBytes: 123 });
    const playback = await adapter.createPresignedPlayback(key);
    for (const grant of [upload, playback]) {
      expect(new URL(grant.url).searchParams.get("X-Amz-Expires")).toBe("4");
      expect(grant.expiresAt).toBe("2026-02-01T20:15:16.000Z");
    }
    const shorter = await adapter.createPresignedPlayback(key, { ttlSeconds: 2 });
    expect(new URL(shorter.url).searchParams.get("X-Amz-Expires")).toBe("2");
  });

  it.each(["2026-02-01T20:15:10Z", "2026-02-01T20:15:13Z", "invalid"])(
    "rejects grants without a full second of a valid credential session (%s)",
    async (sessionExpiresAt) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-02-01T20:15:12.875Z"));
      const adapter = new S3VideoStorageAdapter({ ...options, sessionExpiresAt });
      const error = { code: "session_expired", provider: "s3-media" };
      await expect(adapter.createPresignedUpload(key, { contentType: "video/mp4", sizeBytes: 123 })).rejects.toMatchObject(error);
      await expect(adapter.createPresignedPlayback(key)).rejects.toMatchObject(error);
    },
  );

  it("deletes all pages of versions for the exact key, with the latest entry last", async () => {
    const versionedKey = "users/user-1/clip & %.mp4";
    const xmlKey = "users/user-1/clip &amp; %.mp4";
    const fakeFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { headers: { "x-amz-version-id": "current" } }))
      .mockResolvedValueOnce(new Response(`
        <ListVersionsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
          <IsTruncated>true</IsTruncated>
          <NextKeyMarker>${xmlKey}</NextKeyMarker><NextVersionIdMarker>older+/=</NextVersionIdMarker>
          <DeleteMarker><Key>${xmlKey}</Key><VersionId>marker</VersionId><IsLatest>false</IsLatest></DeleteMarker>
          <Version><Key>${xmlKey}</Key><VersionId>current</VersionId><IsLatest>true</IsLatest></Version>
        </ListVersionsResult>`))
      .mockResolvedValueOnce(new Response(`
        <ListVersionsResult>
          <IsTruncated>false</IsTruncated>
          <Version><Key>${xmlKey}</Key><VersionId>older+/=</VersionId><IsLatest>false</IsLatest></Version>
          <Version><Key>${xmlKey}.other</Key><VersionId>wrong-key</VersionId><IsLatest>true</IsLatest></Version>
        </ListVersionsResult>`))
      .mockResolvedValue(new Response(null, { status: 204 }));
    const adapter = new S3VideoStorageAdapter({ ...options, fetch: fakeFetch });
    await expect(adapter.hardDelete(versionedKey)).resolves.toEqual({ key: versionedKey, deleted: true });
    expect(fakeFetch.mock.calls.map(([input, init]) => {
      const url = new URL(String(input));
      expect(new Headers(init?.headers).get("authorization")).toMatch(/Signature=[0-9a-f]{64}$/);
      return [init?.method, url.pathname, Object.fromEntries(url.searchParams)];
    })).toEqual([
      ["HEAD", "/video-bucket/users/user-1/clip%20%26%20%25.mp4", {}],
      ["GET", "/video-bucket", { prefix: versionedKey, versions: "" }],
      ["GET", "/video-bucket", { prefix: versionedKey, versions: "", "key-marker": versionedKey, "version-id-marker": "older+/=" }],
      ["DELETE", "/video-bucket/users/user-1/clip%20%26%20%25.mp4", { versionId: "older+/=" }],
      ["DELETE", "/video-bucket/users/user-1/clip%20%26%20%25.mp4", { versionId: "marker" }],
      ["DELETE", "/video-bucket/users/user-1/clip%20%26%20%25.mp4", { versionId: "current" }],
    ]);
    expect(String(fakeFetch.mock.calls[3]?.[0])).toContain("?versionId=older%2B%2F%3D");
  });

  it.each([true, false])("cleans up delete markers detected on HEAD (%s) or DELETE", async (onHead) => {
    const simpleKey = "users/clip.mp4";
    const marker = { "x-amz-delete-marker": "true" };
    const fakeFetch = vi.fn<typeof fetch>();
    if (onHead) {
      fakeFetch.mockResolvedValueOnce(new Response(null, { status: 404, headers: marker }));
    } else {
      fakeFetch.mockResolvedValueOnce(new Response(null, { headers: { "x-amz-version-id": "null" } }))
        .mockResolvedValueOnce(new Response(null, { status: 204, headers: marker }));
    }
    fakeFetch
      .mockResolvedValueOnce(new Response(`
        <ListVersionsResult><IsTruncated>false</IsTruncated>
          <DeleteMarker><Key>${simpleKey}</Key><VersionId>old-marker</VersionId><IsLatest>true</IsLatest></DeleteMarker>
          <Version><Key>${simpleKey}</Key><VersionId>null</VersionId><IsLatest>false</IsLatest></Version>
        </ListVersionsResult>`))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const adapter = new S3VideoStorageAdapter({ ...options, fetch: fakeFetch });
    await expect(adapter.hardDelete(simpleKey)).resolves.toEqual({ key: simpleKey, deleted: true });
    await expect(adapter.hardDelete(simpleKey)).resolves.toEqual({ key: simpleKey, deleted: false });
    expect(fakeFetch.mock.calls.map(([, init]) => init?.method)).toEqual([
      "HEAD", ...(onHead ? [] : ["DELETE"]), "GET", "DELETE", "DELETE", "HEAD",
    ]);
  });

  it.each(["Version", "DeleteMarker"])("does not delete the latest %s if an older version cannot be deleted", async (tag) => {
    const simpleKey = "users/clip.mp4";
    const head = tag === "Version"
      ? new Response(null, { headers: { "x-amz-version-id": "current" } })
      : new Response(null, { status: 404, headers: { "x-amz-delete-marker": "true" } });
    const fakeFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(head)
      .mockResolvedValueOnce(new Response(`
        <ListVersionsResult><IsTruncated>false</IsTruncated>
          <${tag}><Key>${simpleKey}</Key><VersionId>current</VersionId><IsLatest>true</IsLatest></${tag}>
          <Version><Key>${simpleKey}</Key><VersionId>older</VersionId><IsLatest>false</IsLatest></Version>
        </ListVersionsResult>`))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    const adapter = new S3VideoStorageAdapter({ ...options, fetch: fakeFetch });
    await expect(adapter.hardDelete(simpleKey)).rejects.toMatchObject({ code: "video_storage_request_failed" });
    expect(fakeFetch.mock.calls.filter(([, init]) => init?.method === "DELETE").map(
      ([input]) => new URL(String(input)).searchParams.get("versionId"),
    )).toEqual(["older"]);
  });

  it("handles empty version listings and fails if the listing is invalid", async () => {
    const marker = { "x-amz-delete-marker": "true" };
    const fakeFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404, headers: marker }))
      .mockResolvedValueOnce(new Response("<ListVersionsResult><IsTruncated>false</IsTruncated></ListVersionsResult>"))
      .mockResolvedValueOnce(new Response(null, { status: 404, headers: marker }))
      .mockResolvedValueOnce(new Response("<ListVersionsResult><IsTruncated>true</IsTruncated></ListVersionsResult>"));
    const adapter = new S3VideoStorageAdapter({ ...options, fetch: fakeFetch });
    await expect(adapter.hardDelete(key)).resolves.toEqual({ key, deleted: false });
    await expect(adapter.hardDelete(key)).rejects.toMatchObject({ code: "invalid_video_versions" });
    expect(fakeFetch).toHaveBeenCalledTimes(4);
  });
});
