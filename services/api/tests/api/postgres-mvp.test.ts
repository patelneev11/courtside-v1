import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FEEDBACK_TEMPLATES, type ClipProvider } from "@courtside/ai-coach";
import { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { createApiServer } from "../../src/app.js";
import { createSandboxEnrollmentPayments } from "../../src/compete/enrollment-stripe.js";
import { MemoryBookStore } from "../../src/db/book-store.js";
import { createClipVideoStorage } from "../../src/db/clip-video-storage.js";
import { MemoryAuthStore } from "../../src/db/memory-store.js";
import { PostgresActivityStore } from "../../src/db/postgres-activity-store.js";
import { PostgresCoachRunner } from "../../src/db/postgres-coach-runner.js";
import { PostgresCoachStore } from "../../src/db/postgres-coach-store.js";
import { createBookingClubFixture, createInstantBookingFixture } from "../../src/integrations/booking-fixture.js";
import { createPostgresApiServer, parseCorsOrigins } from "../../src/postgres-server.js";
import { coachProviderFixture } from "../coach-provider-fixture.js";
import { videoFixture } from "../video-fixture.js";

const { TEST_AUTH_DATABASE_URL, TEST_APP_DATABASE_URL, TEST_SERVICE_DATABASE_URL } = process.env;
const configured = Boolean(TEST_AUTH_DATABASE_URL && TEST_APP_DATABASE_URL && TEST_SERVICE_DATABASE_URL);
const webOrigin = "http://127.0.0.1:3000";
const adultDob = `${new Date().getUTCFullYear() - 25}-05-15`;

function extractCookie(response: Response) {
  const header = response.headers.get("set-cookie");
  if (!header) throw new Error("Missing Set-Cookie header");
  return header.split(";")[0];
}

async function expectStatus(response: Response, expected: number) {
  if (response.status !== expected) {
    throw new Error(`Expected ${expected}, got ${response.status} at ${response.url}: ${await response.text()}`);
  }
  return response;
}

describe("CORS, no-fallback guards, and sandbox provider enforcement", () => {
  it("requires persistent clip storage outside loopback only when AI Coach is configured", async () => {
    const config = {
      authUrl: "https://api.courtside.example",
      authSecret: "test",
      authDatabaseUrl: "postgres://localhost/test",
      appDatabaseUrl: "postgres://localhost/test",
      serviceDatabaseUrl: "postgres://localhost/test",
    };
    vi.stubEnv("CLIP_STORAGE_DIR", undefined);
    try {
      const api = createPostgresApiServer(config);
      try {
        expect(api.localSandbox).toBe(false);
        expect(api.coachRunner).toBeUndefined();
      } finally {
        await api.close();
      }
      expect(() => createPostgresApiServer({ ...config, coachTermsFor: () => undefined }))
        .toThrow("CLIP_STORAGE_DIR is required outside loopback");
      expect(() => createPostgresApiServer({ ...config, coachRunnerOptions: {} }))
        .toThrow("CLIP_STORAGE_DIR is required outside loopback");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("parses local dev and explicit CORS origins and rejects non-loopback HTTP", () => {
    const devIp = parseCorsOrigins(undefined, "http://127.0.0.1:3001", true);
    expect(devIp).toEqual(expect.arrayContaining([
      "http://127.0.0.1:3001", "http://127.0.0.1:3000", "http://localhost:8081", "http://127.0.0.1:8081",
    ]));
    expect(devIp).not.toContain("http://localhost:3000");
    const devLocalhost = parseCorsOrigins(undefined, "http://localhost:3001", true);
    expect(devLocalhost).toEqual(expect.arrayContaining([
      "http://localhost:3001", "http://localhost:3000", "http://localhost:8081", "http://127.0.0.1:8081",
    ]));
    expect(parseCorsOrigins(undefined, "https://api.courtside.example", false)).toEqual(["https://api.courtside.example"]);
    expect(parseCorsOrigins("https://app.courtside.example, http://localhost:3000", "https://api.courtside.example", false))
      .toEqual(["https://api.courtside.example", "https://app.courtside.example", "http://localhost:3000"]);
    expect(() => parseCorsOrigins("http://evil.example", "https://api.courtside.example", false)).toThrow(/Invalid CORS_ORIGINS/);
  });

  it("refuses to fall back to in-memory phase receipts when PostgreSQL stores are configured", () => {
    const dummyPool = {} as Pool;
    expect(() => createApiServer({
      store: new MemoryAuthStore(),
      origin: "http://127.0.0.1:3001",
      authSecret: "secret",
      activity: new PostgresActivityStore(dummyPool, dummyPool),
    })).toThrow(/phaseReceipts is required/);
    expect(() => createApiServer({
      store: new MemoryAuthStore(),
      origin: "http://127.0.0.1:3001",
      authSecret: "secret",
      postgresCoach: new PostgresCoachStore(dummyPool, dummyPool),
    })).toThrow(/phaseReceipts is required/);
  });

  it("rejects non-sandbox AI Coach providers in PostgresCoachRunner", () => {
    const liveProvider = {
      mode: "live",
      async analyze() { throw new Error("never called"); },
    } as unknown as ClipProvider;
    expect(() => new PostgresCoachRunner({} as Pool, { provider: liveProvider })).toThrow();
  });

  it("handles CORS preflight for trusted local origins and rejects foreign origins", async () => {
    const server = createApiServer({
      store: new MemoryAuthStore(),
      origin: "http://127.0.0.1:3001",
      allowedOrigins: [webOrigin],
      authSecret: "secret",
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as { port: number };
    const base = `http://127.0.0.1:${port}/api/v1`;
    try {
      const okPreflight = await fetch(`${base}/auth/login`, {
        method: "OPTIONS",
        headers: { origin: webOrigin, "access-control-request-method": "POST" },
      });
      expect(okPreflight.status).toBe(204);
      expect(okPreflight.headers.get("access-control-allow-origin")).toBe(webOrigin);
      expect(okPreflight.headers.get("access-control-allow-credentials")).toBe("true");
      expect(okPreflight.headers.get("access-control-allow-headers")).toContain("X-CSRF-Token");
      expect(okPreflight.headers.get("access-control-allow-headers")).toContain("Idempotency-Key");
      expect(okPreflight.headers.get("access-control-allow-headers")).toContain("Authorization");
      expect(okPreflight.headers.get("vary")).toBe("Origin");

      const badPreflight = await fetch(`${base}/auth/login`, {
        method: "OPTIONS",
        headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
      });
      expect(badPreflight.status).toBe(403);
      expect(badPreflight.headers.get("access-control-allow-origin")).toBeNull();
      expect(badPreflight.headers.get("vary")).toBe("Origin");
      const untrustedHealth = await fetch(`${base}/health`, { headers: { origin: "https://evil.example" } });
      expect(untrustedHealth.headers.get("access-control-allow-origin")).toBeNull();
      expect(untrustedHealth.headers.get("vary")).toBe("Origin");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("confirms local sandbox paid league enrollment payment intents without STRIPE_SECRET_KEY", async () => {
    const payments = createSandboxEnrollmentPayments();
    const started = await payments.start(randomUUID(), "USD", 2500);
    expect(started.paymentIntentId).toMatch(/^pi_test_/);
    expect(started.paymentState).toBe("succeeded");
    expect(started.paymentAction).toBeNull();
    const current = await payments.state(started.paymentIntentId);
    expect(current.paymentState).toBe("succeeded");
  });

  it("confirms paid sandbox bookings immediately without waiting for an external webhook", async () => {
    const clubId = randomUUID();
    const start = new Date(Date.now() + 24 * 60 * 60 * 1000);
    start.setUTCMinutes(0, 0, 0);
    const end = new Date(start.getTime() + 60 * 60 * 1000);
    const auth = new MemoryAuthStore();
    const adapter = createBookingClubFixture({
      clubId,
      slots: [{
        slotRef: "instant-slot-1", startAt: start.toISOString(), endAt: end.toISOString(),
        clubTimeZone: "America/Chicago", quote: { currency: "USD", amountMinor: 5000 },
      }],
    });
    const server = createApiServer({
      store: auth,
      origin: "http://127.0.0.1:3001",
      allowedOrigins: [webOrigin],
      authSecret: "secret",
      booking: {
        store: new MemoryBookStore({
          clubs: [{
            id: clubId, name: "Instant Club", city: "Austin", state: "TX", timezone: "America/Chicago",
            approved: true, adapter, courtNames: { "instant-slot-1": "Court 1" }, courtIds: { "instant-slot-1": "c1" },
          }],
        }),
        stripe: createInstantBookingFixture(),
      },
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as { port: number };
    const base = `http://127.0.0.1:${port}/api/v1`;
    try {
      const email = `instant-${randomUUID()}@example.test`;
      await expectStatus(await fetch(`${base}/auth/signup`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password: "instant-passphrase-123", name: "Instant", role: "player", dateOfBirth: adultDob }),
      }), 201);
      const { accessToken } = await (await expectStatus(await fetch(`${base}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password: "instant-passphrase-123", transport: "bearer" }),
      }), 200)).json() as { accessToken: string };
      await expectStatus(await fetch(
        `${base}/clubs/${clubId}/availability?startsAt=${encodeURIComponent(new Date(start.getTime() - 60_000).toISOString())}&endsAt=${encodeURIComponent(end.toISOString())}`,
        { headers: { authorization: `Bearer ${accessToken}` } },
      ), 200);
      const bookingRes = await expectStatus(await fetch(`${base}/bookings`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
          "idempotency-key": randomUUID(),
        },
        body: JSON.stringify({ kind: "court", clubId, slotRef: "instant-slot-1" }),
      }), 201);
      const booking = await bookingRes.json() as { status: string; paymentState: string };
      expect(booking).toMatchObject({ status: "confirmed", paymentState: "succeeded" });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
  it("refunds a persisted sandbox payment using a fresh instant booking fixture", async () => {
    const input = { bookingId: randomUUID(), customerId: "cus_fixture", currency: "USD", amountMinor: 1_000 };
    const initial = createInstantBookingFixture();
    const intent = await initial.createBookingPaymentIntent(input, "initial-payment");
    expect((await initial.capturePaymentIntent(intent.id, "capture-payment")).status).toBe("succeeded");

    const restarted = createInstantBookingFixture(async (id) => id === intent.id ? input : undefined);
    const refund = await restarted.refundPayment(intent.id, "refund-payment");
    expect(refund).toMatchObject({
      paymentIntentId: intent.id, status: "succeeded", amountMinor: 1_000, refundedAmountMinor: 1_000,
    });
    expect(await restarted.refundPayment(intent.id, "refund-payment")).toEqual(refund);
    await expect(restarted.refundPayment("pi_unknown", "unknown-payment")).rejects.toThrow("The payment was not found.");
  });
});

describe.skipIf(!configured)("Standalone Postgres 16 MVP verification (migrations 0001-0006)", () => {
  const authSecret = randomBytes(32).toString("base64url");

  async function startStandalone(authUrl = "http://127.0.0.1:3001") {
    const instance = createPostgresApiServer({
      authUrl,
      authSecret,
      authDatabaseUrl: TEST_AUTH_DATABASE_URL!,
      appDatabaseUrl: TEST_APP_DATABASE_URL!,
      serviceDatabaseUrl: TEST_SERVICE_DATABASE_URL!,
      ...(authUrl.startsWith("http:") ? {
        coachRunnerOptions: { pollIntervalMs: 50, purgeIntervalMs: 60_000, provider: coachProviderFixture() },
      } : {}),
    });
    instance.server.listen(0, "127.0.0.1");
    await once(instance.server, "listening");
    const { port } = instance.server.address() as { port: number };
    return { ...instance, base: `http://127.0.0.1:${port}/api/v1` };
  }

  it("fails closed for coach payouts outside the local sandbox", async () => {
    const clipDir = await mkdtemp(join(tmpdir(), "api-mvp-clips-"));
    const previous = process.env.CLIP_STORAGE_DIR;
    process.env.CLIP_STORAGE_DIR = clipDir;
    const app = await startStandalone("https://api.courtside.example").finally(() => {
      if (previous === undefined) delete process.env.CLIP_STORAGE_DIR;
      else process.env.CLIP_STORAGE_DIR = previous;
    });
    try {
      const { token } = await signUpAndBearerLogin(
        app.base, `mvp-coach-payout-${randomUUID()}@example.test`, "court side serve return", "coach",
      );
      const response = await expectStatus(await fetch(`${app.base}/coaches/me/payouts`, {
        headers: { authorization: `Bearer ${token}` },
      }), 503);
      expect(await response.json()).toMatchObject({ error: { code: "BOOKING_PROVIDER_UNAVAILABLE" } });
    } finally {
      await app.close();
      await rm(clipDir, { recursive: true, force: true });
    }
  });

  it("checks sandbox upload grants before reading the body and requires the expected content type", async () => {
    const app = await startStandalone();
    try {
      const { token } = await signUpAndBearerLogin(
        app.base, `mvp-upload-${randomUUID()}@example.test`, "court side serve return", "player",
      );
      const headers = () => ({
        authorization: `Bearer ${token}`, "content-type": "application/json", "idempotency-key": randomUUID(),
      });
      await expectStatus(await fetch(`${app.base}/ai-coach/consent`, {
        method: "PUT", headers: headers(), body: JSON.stringify({ policyVersion: "v1", video: true, health: true }),
      }), 204);
      const upload = await (await expectStatus(await fetch(`${app.base}/ai-coach/clips/uploads`, {
        method: "POST", headers: headers(), body: JSON.stringify({ contentType: "video/mp4", sizeBytes: 4 }),
      }), 201)).json() as { id: string; uploadUrl: string };
      const grant = new URL(upload.uploadUrl).searchParams.get("grant")!;
      const path = `${app.base}/ai-coach/clips/uploads/${upload.id}`;
      const url = `${path}?grant=${encodeURIComponent(grant)}`;
      const malformed = { method: "PUT", headers: { "content-type": "application/json" }, body: "{" };
      await expectStatus(await fetch(path, malformed), 400);
      await expectStatus(await fetch(`${path}?grant=${randomUUID()}`, malformed), 404);
      await expectStatus(await fetch(url, { method: "PUT", body: new Uint8Array(4) }), 400);
      for (const contentType of [undefined, "", "text/plain", "video/webm"]) {
        const response = await expectStatus(await fetch(url, {
          method: "PUT", headers: malformed.headers, body: JSON.stringify({ contentType, sizeBytes: 4, durationMs: 3_000 }),
        }), 400);
        expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
      }
      await expectStatus(await fetch(url, malformed), 400);
      await app.pools[2].query("UPDATE app.clips SET expires_at = now() - interval '1 second' WHERE id = $1", [upload.id]);
      const expired = await expectStatus(await fetch(url, malformed), 404);
      expect(await expired.json()).toMatchObject({ error: { code: "CLIP_UPLOAD_NOT_FOUND" } });
      const admission = await expectStatus(await fetch(`${app.base}/ai-coach/jobs`, {
        method: "POST", headers: headers(), body: JSON.stringify({ uploadId: upload.id }),
      }), 409);
      expect(await admission.json()).toMatchObject({ error: { code: "CLIP_UPLOAD_EXPIRED" } });
    } finally {
      await app.close();
    }
  });

  it("rate-limits sandbox upload attempts before grant validation", async () => {
    const app = await startStandalone();
    try {
      const url = `${app.base}/ai-coach/clips/uploads/${randomUUID()}?grant=${randomUUID()}`;
      for (let attempt = 0; attempt < 20; attempt++) {
        await expectStatus(await fetch(url, { method: "PUT" }), 404);
      }
      const limited = await expectStatus(await fetch(url, { method: "PUT" }), 429);
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(await limited.json()).toMatchObject({ error: { code: "RATE_LIMITED" } });
    } finally {
      await app.close();
    }
  });

  it("purges stored video for expired pending uploads", async () => {
    const clipVideo = createClipVideoStorage("http://127.0.0.1:3001", authSecret);
    const app = await startStandalone();
    try {
      const { token } = await signUpAndBearerLogin(
        app.base, `mvp-expired-upload-${randomUUID()}@example.test`, "court side serve return", "player",
      );
      const jsonHeaders = () => ({
        authorization: `Bearer ${token}`, "content-type": "application/json", "idempotency-key": randomUUID(),
      });
      await expectStatus(await fetch(`${app.base}/ai-coach/consent`, {
        method: "PUT", headers: jsonHeaders(), body: JSON.stringify({ policyVersion: "v1", video: true, health: true }),
      }), 204);
      const { id } = await (await expectStatus(await fetch(`${app.base}/ai-coach/clips/uploads`, {
        method: "POST", headers: jsonHeaders(), body: JSON.stringify({ contentType: "video/mp4", sizeBytes: videoFixture.length }),
      }), 201)).json() as { id: string };
      await clipVideo.writeUpload(id, videoFixture, { contentType: "video/mp4" });
      await app.pools[2].query("UPDATE app.clips SET expires_at = now() - interval '1 second' WHERE id = $1", [id]);
      expect((await app.coachRunner!.purgeNow()).purgedClips).toBeGreaterThan(0);
      expect(await clipVideo.headObject(id)).toBeNull();
    } finally {
      await app.close();
    }
  });

  async function signUpAndCookieLogin(base: string, email: string, password: string, role: "player" | "coach") {
    await expectStatus(await fetch(`${base}/auth/signup`, {
      method: "POST",
      headers: { origin: webOrigin, "content-type": "application/json" },
      body: JSON.stringify({ email, password, name: `${role} Web`, role, dateOfBirth: adultDob }),
    }), 201);
    const csrfRes = await expectStatus(await fetch(`${base}/auth/csrf`, { headers: { origin: webOrigin } }), 200);
    expect(csrfRes.headers.get("access-control-allow-origin")).toBe(webOrigin);
    expect(csrfRes.headers.get("access-control-allow-credentials")).toBe("true");
    const { csrfToken } = await csrfRes.json() as { csrfToken: string };
    const loginRes = await expectStatus(await fetch(`${base}/auth/login`, {
      method: "POST",
      headers: {
        origin: webOrigin,
        "content-type": "application/json",
        cookie: extractCookie(csrfRes),
        "x-csrf-token": csrfToken,
      },
      body: JSON.stringify({ email, password, transport: "cookie" }),
    }), 200);
    const loginBody = await loginRes.json() as {
      transport: string;
      session: { account: { id: string }; csrfToken: string };
    };
    return {
      userId: loginBody.session.account.id,
      cookie: extractCookie(loginRes),
      csrfToken: loginBody.session.csrfToken,
    };
  }

  async function signUpAndBearerLogin(base: string, email: string, password: string, role: "player" | "coach") {
    await expectStatus(await fetch(`${base}/auth/signup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, name: `${role} Mobile`, role, dateOfBirth: adultDob }),
    }), 201);
    const loginRes = await expectStatus(await fetch(`${base}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, transport: "bearer" }),
    }), 200);
    const loginBody = await loginRes.json() as {
      transport: string;
      accessToken: string;
      session: { account: { id: string }; csrfToken: null };
    };
    expect(loginBody.session.csrfToken).toBeNull();
    return { userId: loginBody.session.account.id, token: loginBody.accessToken };
  }

  it("verifies Phase 1-4 routes live on PostgreSQL 16 with Web cookie+CSRF+CORS and Mobile bearer auth", async () => {
    const app = await startStandalone();
    try {
      const health = await expectStatus(await fetch(`${app.base}/health`, { headers: { origin: webOrigin } }), 200);
      expect(await health.json()).toEqual({ status: "ok" });
      expect(health.headers.get("access-control-allow-origin")).toBe(webOrigin);

      const password = "court side serve return";
      const webPlayer = await signUpAndCookieLogin(app.base, `mvp-web-${randomUUID()}@example.test`, password, "player");
      const mobilePlayer = await signUpAndBearerLogin(app.base, `mvp-mob-${randomUUID()}@example.test`, password, "player");
      const coachUser = await signUpAndBearerLogin(app.base, `mvp-coach-${randomUUID()}@example.test`, password, "coach");

      const webHeaders = (extra?: Record<string, string>) => ({
        origin: webOrigin,
        cookie: webPlayer.cookie,
        "x-csrf-token": webPlayer.csrfToken,
        ...extra,
      });
      const mobileHeaders = (token: string, extra?: Record<string, string>) => ({
        authorization: `Bearer ${token}`,
        ...extra,
      });

      // CSRF protection on cookie writes
      await expectStatus(await fetch(`${app.base}/me`, {
        method: "PATCH",
        headers: { origin: webOrigin, cookie: webPlayer.cookie, "content-type": "application/json" },
        body: JSON.stringify({ name: "No CSRF" }),
      }), 403);

      // Phase 1: session, me, entitlements
      await expectStatus(await fetch(`${app.base}/auth/session`, { headers: webHeaders() }), 200);
      await expectStatus(await fetch(`${app.base}/me`, { headers: mobileHeaders(mobilePlayer.token) }), 200);
      await expectStatus(await fetch(`${app.base}/me`, {
        method: "PATCH",
        headers: webHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ name: "Updated Web Player" }),
      }), 200);
      await expectStatus(await fetch(`${app.base}/me/entitlements`, { headers: webHeaders() }), 200);

      // Phase 2: player & coach profiles, directory, clubs, classes, bookings
      await expectStatus(await fetch(`${app.base}/profiles/player/me`, {
        method: "PUT",
        headers: webHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ displayName: "Web Ace", provisionalSkillBand: "4.0", homeCity: "Austin", homeState: "TX" }),
      }), 201);
      await expectStatus(await fetch(`${app.base}/profiles/player/me`, { headers: webHeaders() }), 200);
      await expectStatus(await fetch(`${app.base}/profiles/player/me`, {
        method: "PUT",
        headers: mobileHeaders(mobilePlayer.token, { "content-type": "application/json" }),
        body: JSON.stringify({ displayName: "Mobile Ace", provisionalSkillBand: "4.0", homeCity: "Austin", homeState: "TX" }),
      }), 201);
      await expectStatus(await fetch(`${app.base}/profiles/coach/me`, {
        method: "PUT",
        headers: mobileHeaders(coachUser.token, { "content-type": "application/json" }),
        body: JSON.stringify({
          displayName: "Coach Taylor", bio: "USPTA certified", certifications: ["USPTA"],
          hourlyRateCents: 9000, homeCity: "Austin", homeState: "TX", isPublic: true,
        }),
      }), 201);
      await expectStatus(await fetch(`${app.base}/profiles/coach/me`, { headers: mobileHeaders(coachUser.token) }), 200);
      await expectStatus(await fetch(`${app.base}/coaches`, { headers: webHeaders() }), 200);
      await expectStatus(await fetch(`${app.base}/coaches/${coachUser.userId}`, { headers: webHeaders() }), 200);
      const from = new Date(Date.now() + 3_600_000).toISOString();
      const to = new Date(Date.now() + 7_200_000).toISOString();
      await expectStatus(await fetch(
        `${app.base}/coaches/${coachUser.userId}/availability?startsAt=${encodeURIComponent(from)}&endsAt=${encodeURIComponent(to)}`,
        { headers: webHeaders() },
      ), 200);
      await expectStatus(await fetch(`${app.base}/clubs`, { headers: webHeaders() }), 200);
      await expectStatus(await fetch(`${app.base}/classes`, { headers: webHeaders() }), 200);
      await expectStatus(await fetch(`${app.base}/bookings`, { headers: webHeaders() }), 200);

      // Coach classes + Connect Express status, onboarding, and payouts (adult coach only; players forbidden)
      await expectStatus(await fetch(`${app.base}/coaches/me/classes`, { headers: webHeaders() }), 403);
      const coachClasses = await (await expectStatus(
        await fetch(`${app.base}/coaches/me/classes`, { headers: mobileHeaders(coachUser.token) }), 200,
      )).json();
      expect(coachClasses).toEqual({ items: [], nextCursor: null });
      const classId = randomUUID();
      await app.pools[2].query(
        `INSERT INTO app.coach_classes (id, coach_id, club_id, title, starts_at, ends_at, max_players, status)
         VALUES ($1, $2, $3, 'Venue fixture', now() + interval '2 days', now() + interval '49 hours', 4, 'published')`,
        [classId, coachUser.userId, "20000000-0000-4000-8000-000000000001"],
      );
      const coachClassesWithVenue = await (await expectStatus(
        await fetch(`${app.base}/coaches/me/classes`, { headers: mobileHeaders(coachUser.token) }), 200,
      )).json();
      expect(coachClassesWithVenue).toMatchObject({
        items: [{
          session: { id: classId, venue: {
            name: "Arlington Pilot Tennis", address: "1 Fixture Way", city: "Arlington Heights", state: "IL",
          } }, visibility: "invite_only",
        }],
        nextCursor: null,
      });
      await expectStatus(await fetch(`${app.base}/coaches/me/connect`, { headers: webHeaders() }), 403);
      const connectBefore = await (await expectStatus(
        await fetch(`${app.base}/coaches/me/connect`, { headers: mobileHeaders(coachUser.token) }), 200,
      )).json() as Record<string, unknown>;
      expect(connectBefore).toEqual({
        mode: "sandbox", onboardingState: "not_started", chargesEnabled: false, payoutsEnabled: false,
      });
      expect(JSON.stringify(connectBefore)).not.toContain("acct_");
      const onboardingKey = randomUUID();
      const onboardingRes = await expectStatus(await fetch(`${app.base}/coaches/me/connect/onboarding`, {
        method: "POST",
        headers: mobileHeaders(coachUser.token, { "idempotency-key": onboardingKey }),
      }), 201);
      const onboarding = await onboardingRes.json() as { url: string; expiresAt: string };
      expect(onboarding.url).toMatch(/^https:\/\//);
      expect(Number.isNaN(Date.parse(onboarding.expiresAt))).toBe(false);
      // Idempotent replay returns same link
      const replayOnboarding = await (await expectStatus(await fetch(`${app.base}/coaches/me/connect/onboarding`, {
        method: "POST",
        headers: mobileHeaders(coachUser.token, { "idempotency-key": onboardingKey }),
      }), 201)).json() as { url: string; expiresAt: string };
      expect(replayOnboarding).toEqual(onboarding);
      const connectAfter = await (await expectStatus(
        await fetch(`${app.base}/coaches/me/connect`, { headers: mobileHeaders(coachUser.token) }), 200,
      )).json();
      expect(connectAfter).toEqual({
        mode: "sandbox", onboardingState: "pending", chargesEnabled: false, payoutsEnabled: false,
      });
      const payouts = await (await expectStatus(
        await fetch(`${app.base}/coaches/me/payouts`, { headers: mobileHeaders(coachUser.token) }), 200,
      )).json();
      expect(payouts).toEqual({ items: [], nextCursor: null });

      // Phase 3: play overview, leagues, matches, gauntlet, rating history, safety
      await expectStatus(await fetch(`${app.base}/play`, { headers: webHeaders() }), 200);
      await expectStatus(await fetch(`${app.base}/leagues`, { headers: webHeaders() }), 200);
      await expectStatus(await fetch(`${app.base}/matches`, { headers: webHeaders() }), 200);
      const runRes = await expectStatus(await fetch(`${app.base}/gauntlet/runs`, {
        method: "POST",
        headers: webHeaders({ "idempotency-key": randomUUID() }),
      }), 201);
      const run = await runRes.json() as { id: string; status: string };
      await expectStatus(await fetch(`${app.base}/gauntlet/runs`, { headers: webHeaders() }), 200);
      await expectStatus(await fetch(`${app.base}/gauntlet/runs/${run.id}`, { headers: webHeaders() }), 200);
      await expectStatus(await fetch(`${app.base}/gauntlet/runs/${run.id}/cancel`, {
        method: "POST",
        headers: webHeaders({ "idempotency-key": randomUUID() }),
      }), 200);
      await expectStatus(await fetch(`${app.base}/profiles/player/me/rating-history`, { headers: webHeaders() }), 200);
      await expectStatus(await fetch(`${app.base}/safety/reports`, {
        method: "POST",
        headers: mobileHeaders(mobilePlayer.token, { "content-type": "application/json", "idempotency-key": randomUUID() }),
        body: JSON.stringify({ target: { kind: "profile", id: coachUser.userId }, reason: "other", details: "Test report" }),
      }), 201);

      // Phase 4: sessions, feed, kudos, comments, leaderboard visibility
      const sessionRes = await expectStatus(await fetch(`${app.base}/sessions`, {
        method: "POST",
        headers: webHeaders({ "content-type": "application/json", "idempotency-key": randomUUID() }),
        body: JSON.stringify({ startsAt: "2026-03-01T10:00:00Z", endsAt: "2026-03-01T11:00:00Z" }),
      }), 201);
      const createdSession = await sessionRes.json() as { id: string };
      await expectStatus(await fetch(`${app.base}/sessions`, { headers: webHeaders() }), 200);
      await expectStatus(await fetch(`${app.base}/sessions/${createdSession.id}`, { headers: webHeaders() }), 200);

      const postRes = await expectStatus(await fetch(`${app.base}/feed`, {
        method: "POST",
        headers: webHeaders({ "content-type": "application/json", "idempotency-key": randomUUID() }),
        body: JSON.stringify({ text: "Great morning hit", visibility: "community" }),
      }), 201);
      const createdPost = await postRes.json() as { id: string };
      await expectStatus(await fetch(`${app.base}/feed`, { headers: mobileHeaders(mobilePlayer.token) }), 200);
      await expectStatus(await fetch(`${app.base}/feed/posts/${createdPost.id}`, { headers: mobileHeaders(mobilePlayer.token) }), 200);
      await expectStatus(await fetch(`${app.base}/feed/posts/${createdPost.id}/kudos`, {
        method: "PUT",
        headers: mobileHeaders(mobilePlayer.token, { "idempotency-key": randomUUID() }),
      }), 204);
      await expectStatus(await fetch(`${app.base}/feed/posts/${createdPost.id}/comments`, {
        method: "POST",
        headers: mobileHeaders(mobilePlayer.token, { "content-type": "application/json", "idempotency-key": randomUUID() }),
        body: JSON.stringify({ text: "Nice session!" }),
      }), 201);
      await expectStatus(await fetch(`${app.base}/feed/posts/${createdPost.id}/comments`, { headers: webHeaders() }), 200);
      await expectStatus(await fetch(`${app.base}/feed/posts/${createdPost.id}/kudos`, {
        method: "DELETE",
        headers: mobileHeaders(mobilePlayer.token, { "idempotency-key": randomUUID() }),
      }), 204);
      await expectStatus(await fetch(`${app.base}/feed/posts/${createdPost.id}`, {
        method: "DELETE",
        headers: webHeaders({ "idempotency-key": randomUUID() }),
      }), 204);

      await expectStatus(await fetch(`${app.base}/leaderboards/me/visibility`, {
        method: "PUT",
        headers: webHeaders({ "content-type": "application/json", "idempotency-key": randomUUID() }),
        body: JSON.stringify({ visible: true }),
      }), 200);
      expect(await (await expectStatus(await fetch(`${app.base}/leaderboards/me/visibility`, { headers: webHeaders() }), 200)).json())
        .toEqual({ visible: true });

      // Logout revokes both cookie and bearer sessions
      await expectStatus(await fetch(`${app.base}/auth/logout`, { method: "POST", headers: webHeaders() }), 204);
      await expectStatus(await fetch(`${app.base}/me`, { headers: webHeaders() }), 401);
      await expectStatus(await fetch(`${app.base}/auth/logout`, {
        method: "POST",
        headers: mobileHeaders(mobilePlayer.token),
      }), 204);
      await expectStatus(await fetch(`${app.base}/me`, { headers: mobileHeaders(mobilePlayer.token) }), 401);
    } finally {
      await app.close();
    }
  });

  it("runs the standalone Postgres AI Coach worker/publisher/purge runner end-to-end across restarts", async () => {
    const app1 = await startStandalone();
    const password = "court side coach return";
    let mobileToken = "";
    let clipId = "";
    let jobId = "";
    try {
      const mobile = await signUpAndBearerLogin(app1.base, `mvp-ai-${randomUUID()}@example.test`, password, "player");
      mobileToken = mobile.token;
      const headers = (extra?: Record<string, string>) => ({
        authorization: `Bearer ${mobileToken}`,
        ...extra,
      });

      await expectStatus(await fetch(`${app1.base}/ai-coach/consent`, {
        method: "PUT",
        headers: headers({ "content-type": "application/json", "idempotency-key": randomUUID() }),
        body: JSON.stringify({ policyVersion: "v1", video: true, health: true }),
      }), 204);

      const uploadRes = await expectStatus(await fetch(`${app1.base}/ai-coach/clips/uploads`, {
        method: "POST",
        headers: headers({ "content-type": "application/json", "idempotency-key": randomUUID() }),
        body: JSON.stringify({ contentType: "video/mp4", sizeBytes: videoFixture.length }),
      }), 201);
      const upload = await uploadRes.json() as { id: string; uploadUrl: string; contentType: string; expiresAt: string };
      clipId = upload.id;
      expect(upload.uploadUrl).toContain(`/api/v1/ai-coach/clips/uploads/${clipId}?grant=`);

      // Admission rejects before upload completes
      const incomplete = await expectStatus(await fetch(`${app1.base}/ai-coach/jobs`, {
        method: "POST",
        headers: headers({ "content-type": "application/json", "idempotency-key": randomUUID() }),
        body: JSON.stringify({ uploadId: clipId }),
      }), 409);
      expect(await incomplete.json()).toMatchObject({ error: { code: "CLIP_UPLOAD_INCOMPLETE" } });

      const uploadGrant = new URL(upload.uploadUrl).search;
      const mobileBytes = new Uint8Array(videoFixture);
      await expectStatus(await fetch(`${app1.base}/ai-coach/clips/uploads/${clipId}${uploadGrant}`, {
        method: "PUT", headers: { "content-type": "video/mp4" }, body: mobileBytes,
      }), 204);

      // Admit job -> publisher + mock worker automatically process it to succeeded
      const admissionRequest = {
        method: "POST",
        headers: headers({ "content-type": "application/json", "idempotency-key": randomUUID() }),
        body: JSON.stringify({ uploadId: clipId }),
      };
      const [firstAdmission, secondAdmission] = await Promise.all([
        fetch(`${app1.base}/ai-coach/jobs`, admissionRequest),
        fetch(`${app1.base}/ai-coach/jobs`, admissionRequest),
      ]);
      const responses = [firstAdmission, secondAdmission];
      const admitRes = await expectStatus(responses.find((response) => response.status === 202) ?? firstAdmission, 202);
      const admitted = await admitRes.json() as { jobId: string };
      jobId = admitted.jobId;
      expect(admitRes.headers.get("location")).toBe(`/api/v1/ai-coach/jobs/${jobId}`);
      const concurrent = responses.find((response) => response !== admitRes)!;
      if (concurrent.status === 409) {
        expect(await concurrent.json()).toMatchObject({ error: { code: "IDEMPOTENCY_IN_PROGRESS" } });
      } else {
        expect(await (await expectStatus(concurrent, 202)).json()).toEqual(admitted);
      }
      const replay = await expectStatus(await fetch(`${app1.base}/ai-coach/jobs`, admissionRequest), 202);
      expect(await replay.json()).toEqual(admitted);
      expect(replay.headers.get("location")).toBe(admitRes.headers.get("location"));

      let statusBody: { status: string; finishedAt: string | null; failureCode: string | null } | undefined;
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const res = await expectStatus(await fetch(`${app1.base}/ai-coach/jobs/${jobId}`, { headers: headers() }), 200);
        statusBody = await res.json() as { status: string; finishedAt: string | null; failureCode: string | null };
        if (statusBody.status === "succeeded" || statusBody.status === "failed" || statusBody.status === "expired") break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(statusBody).toMatchObject({ status: "succeeded", failureCode: null });
      expect(statusBody?.finishedAt).not.toBeNull();

      const feedbackRes = await expectStatus(
        await fetch(`${app1.base}/ai-coach/jobs/${jobId}/feedback`, { headers: headers() }), 200,
      );
      const feedback = await feedbackRes.json() as {
        jobId: string; summary: string; recommendations: string[]; playbackUrl: string;
        hud: { durationMs: number; frames: unknown[]; markers: unknown[] };
      };
      expect(feedback).toMatchObject({
        jobId,
        summary: FEEDBACK_TEMPLATES.early_turn,
        hud: { durationMs: 4000 },
      });
      expect(feedback.hud.frames.length).toBeGreaterThan(0);
      expect(feedback.hud.markers.length).toBeGreaterThan(0);
      const { rows: [storedClip] } = await app1.pools[2].query(
        "SELECT upload_completed_at FROM app.clip_upload_metadata($1)", [clipId],
      );
      expect(storedClip.upload_completed_at).toBeInstanceOf(Date);
      const { rows: frames } = await app1.pools[2].query(
        `SELECT frame_index, timestamp_ms, stroke_phase, landmarks, kinematics
          FROM app.clip_analysis_frames WHERE clip_id = $1 ORDER BY frame_index`, [clipId],
      );
      expect(frames).toHaveLength(feedback.hud.frames.length);
      expect(frames[1]).toMatchObject({
        frame_index: 1, timestamp_ms: 700, stroke_phase: "contact",
        landmarks: [{ joint: "racket_head", x: expect.any(Number), y: expect.any(Number) }],
        kinematics: { racket_speed_m_s: expect.any(Number) },
      });
      const playbackUrl = new URL(feedback.playbackUrl);
      const playback = await expectStatus(await fetch(
        new URL(playbackUrl.pathname + playbackUrl.search, app1.base), { headers: { range: "bytes=0-3" } },
      ), 206);
      expect(new Uint8Array(await playback.arrayBuffer())).toEqual(mobileBytes.slice(0, 4));

      // Web client (cookie + CSRF + CORS) also transitions end-to-end through the same runner
      const web = await signUpAndCookieLogin(app1.base, `mvp-ai-web-${randomUUID()}@example.test`, password, "player");
      const webHeaders = (extra?: Record<string, string>) => ({
        origin: webOrigin, cookie: web.cookie, "x-csrf-token": web.csrfToken, ...extra,
      });
      await expectStatus(await fetch(`${app1.base}/ai-coach/consent`, {
        method: "PUT",
        headers: webHeaders({ "content-type": "application/json", "idempotency-key": randomUUID() }),
        body: JSON.stringify({ policyVersion: "v1", video: true, health: true }),
      }), 204);
      const webUpload = await (await expectStatus(await fetch(`${app1.base}/ai-coach/clips/uploads`, {
        method: "POST",
        headers: webHeaders({ "content-type": "application/json", "idempotency-key": randomUUID() }),
        body: JSON.stringify({ contentType: "video/mp4", sizeBytes: videoFixture.length }),
      }), 201)).json() as { id: string; uploadUrl: string };
      // Complete upload over HTTP using the local sandbox upload-completion route
      const grantToken = new URL(webUpload.uploadUrl).searchParams.get("grant")!;
      await expectStatus(await fetch(
        `${app1.base}/ai-coach/clips/uploads/${webUpload.id}?grant=${encodeURIComponent(grantToken)}`,
        {
          method: "PUT",
          headers: { origin: webOrigin, "content-type": "video/mp4" },
          body: new Uint8Array(videoFixture),
        },
      ), 204);
      const webAdmitRes = await expectStatus(await fetch(`${app1.base}/ai-coach/jobs`, {
        method: "POST",
        headers: webHeaders({ "content-type": "application/json", "idempotency-key": randomUUID() }),
        body: JSON.stringify({ uploadId: webUpload.id }),
      }), 202);
      expect(webAdmitRes.headers.get("access-control-expose-headers")).toContain("Location");
      const { jobId: webJobId } = await webAdmitRes.json() as { jobId: string };
      let webStatus = "";
      const webDeadline = Date.now() + 5_000;
      while (Date.now() < webDeadline) {
        const res = await expectStatus(await fetch(`${app1.base}/ai-coach/jobs/${webJobId}`, { headers: webHeaders() }), 200);
        webStatus = ((await res.json()) as { status: string }).status;
        if (webStatus === "succeeded" || webStatus === "failed" || webStatus === "expired") break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(webStatus).toBe("succeeded");
      const webFeedback = await (await expectStatus(
        await fetch(`${app1.base}/ai-coach/jobs/${webJobId}/feedback`, { headers: webHeaders() }), 200,
      )).json() as { jobId: string; summary: string; hud: { durationMs: number } };
      expect(webFeedback).toMatchObject({
        jobId: webJobId, summary: FEEDBACK_TEMPLATES.early_turn, hud: { durationMs: 4000 },
      });
      const service = app1.pools[2];
      const spend = () => service.query("SELECT attempt, cost_microusd FROM app.ai_coach_spend_ledger WHERE job_id = $1", [webJobId]);
      const spendBefore = (await spend()).rows;
      expect(spendBefore.length).toBeGreaterThan(0);
      const storage = createClipVideoStorage("http://127.0.0.1:3001", authSecret);
      expect(await storage.headObject(webUpload.id)).not.toBeNull();
      await expectStatus(await fetch(`${app1.base}/ai-coach/consent`, {
        method: "DELETE", headers: webHeaders({ "idempotency-key": randomUUID() }),
      }), 204);
      await app1.coachRunner!.purgeNow();
      expect(await storage.headObject(webUpload.id)).toBeNull();
      expect((await service.query("SELECT status, purged_at FROM app.clips WHERE id = $1", [webUpload.id])).rows[0])
        .toMatchObject({ status: "deleted", purged_at: expect.any(Date) });
      expect((await service.query("SELECT id FROM app.clip_analyses WHERE job_id = $1", [webJobId])).rows).toEqual([]);
      expect((await service.query("SELECT id FROM app.clip_analysis_frames WHERE clip_id = $1", [webUpload.id])).rows).toEqual([]);
      expect((await spend()).rows).toEqual(spendBefore);
    } finally {
      await app1.close();
    }

    // Restart standalone server to prove durable PostgreSQL persistence (no in-memory fallback) + purge runner
    const app2 = await startStandalone();
    const service = new Pool({ connectionString: TEST_SERVICE_DATABASE_URL, connectionTimeoutMillis: 2_000 });
    try {
      const headers = (extra?: Record<string, string>) => ({
        authorization: `Bearer ${mobileToken}`,
        ...extra,
      });
      const feedbackAfterRestart = await expectStatus(
        await fetch(`${app2.base}/ai-coach/jobs/${jobId}/feedback`, { headers: headers() }), 200,
      );
      const restartedFeedback = await feedbackAfterRestart.json() as { playbackUrl: string };
      expect(restartedFeedback).toMatchObject({ jobId, summary: FEEDBACK_TEMPLATES.early_turn });
      const signedUrl = new URL(restartedFeedback.playbackUrl);
      const playbackUrl = new URL(signedUrl.pathname + signedUrl.search, app2.base);
      await expectStatus(await fetch(playbackUrl, { method: "HEAD" }), 200);

      // Delete job and clip -> purge runner clears derived data and stamps purged_at
      await expectStatus(await fetch(`${app2.base}/ai-coach/jobs/${jobId}`, {
        method: "DELETE",
        headers: headers({ "idempotency-key": randomUUID() }),
      }), 204);
      await expectStatus(await fetch(playbackUrl, { method: "HEAD" }), 404);
      await expectStatus(await fetch(playbackUrl), 404);
      await expectStatus(await fetch(`${app2.base}/ai-coach/clips/${clipId}`, {
        method: "DELETE",
        headers: headers({ "idempotency-key": randomUUID() }),
      }), 204);

      await app2.coachRunner!.purgeNow();
      const { rows: [jobRow] } = await service.query<{ purged_at: Date | null }>(
        "SELECT purged_at FROM app.ai_coach_jobs WHERE id = $1", [jobId],
      );
      const { rows: [clipRow] } = await service.query<{ purged_at: Date | null }>(
        "SELECT purged_at FROM app.clips WHERE id = $1", [clipId],
      );
      const { rows: analyses } = await service.query("SELECT id FROM app.clip_analyses WHERE job_id = $1", [jobId]);
      const { rows: frames } = await service.query("SELECT id FROM app.clip_analysis_frames WHERE clip_id = $1", [clipId]);
      expect(jobRow.purged_at).not.toBeNull();
      expect(clipRow.purged_at).not.toBeNull();
      expect((await service.query("SELECT storage_key FROM app.clip_upload_metadata($1)", [clipId])).rows).toEqual([]);
      expect(analyses).toHaveLength(0);
      expect(frames).toHaveLength(0);

      await expectStatus(await fetch(`${app2.base}/ai-coach/consent`, {
        method: "DELETE",
        headers: headers({ "idempotency-key": randomUUID() }),
      }), 204);
    } finally {
      await service.end();
      await app2.close();
    }
  });
});
