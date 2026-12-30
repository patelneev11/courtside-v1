import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiServer } from "../../src/app.js";
import type { GoogleCodeExchange } from "../../src/auth/google-provider.js";
import { sessionCookieName } from "../../src/auth/session.js";
import { MemoryAuthStore } from "../../src/db/memory-store.js";

const origin = "https://courtside.example.test";
const authSecret = randomBytes(32).toString("base64url");
const redirectUri = "com.example.courtside:/oauth";
const config = {
  clientId: "web-client",
  clientSecret: randomBytes(32).toString("base64url"),
  redirectUri: `${origin}/api/v1/auth/google/callback`,
  mobileClientIds: ["web-client", "native-client"],
  mobileRedirectUris: [redirectUri],
};
const email = "courtside-test@gmail.com";
const profile = { email, name: "Tennis Player", image: null };
const sub = "google-test-subject";
const currentYear = new Date().getUTCFullYear();
const complete = { role: "player", dateOfBirth: `${currentYear - 22}-01-01`, acceptTerms: true };
const verifier = "v".repeat(43);
let server: Server;

async function fixture(configured = true, options: {
  mobileClientIds?: string[]; perIp?: number; allowedOrigins?: string[]; googleWebOrigin?: string; redirectUri?: string;
} = {}) {
  const store = new MemoryAuthStore();
  const verifyIdToken = vi.fn<(token: string) => Promise<Record<string, unknown>>>(async () => ({
    iss: "https://accounts.google.com", aud: "web-client", exp: Math.floor(Date.now() / 1000) + 600,
    sub, email, email_verified: true, name: profile.name,
  }));
  const exchangeCode = vi.fn<(input: GoogleCodeExchange) => Promise<string>>(async () => "exchanged-id-token");
  server = createApiServer({
    store, origin, authSecret, allowedOrigins: options.allowedOrigins, googleWebOrigin: options.googleWebOrigin,
    googleOAuth: configured ? { config: { ...config, mobileClientIds: options.mobileClientIds ?? config.mobileClientIds,
      redirectUri: options.redirectUri ?? config.redirectUri },
      exchangeCode, verifyIdToken } : null,
    rateLimit: options.perIp === undefined ? undefined : { perIp: options.perIp, perEmail: 5, windowMs: 60_000 },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No API port");
  const base = `http://127.0.0.1:${address.port}/api/v1`;
  const get = (path: string, headers?: Record<string, string>) =>
    fetch(`${base}/auth/google/${path}`, { redirect: "manual", headers });
  const post = (path: string, data: unknown, headers?: Record<string, string>) => fetch(`${base}/auth/google/${path}`, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(data),
  });
  const me = (headers: Record<string, string>) => fetch(`${base}/me`, { headers });
  return { store, verifyIdToken, exchangeCode, get, post, me };
}

afterEach(async () => {
  if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function failure(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: { code } });
}

function cookie(response: Response, name: string) {
  return response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`));
}

async function web(fixtures: Awaited<ReturnType<typeof fixture>>, next = "/match?from=home") {
  const start = await fixtures.get(next ? `start?next=${encodeURIComponent(next)}` : "start");
  expect(start.status).toBe(302);
  const authorization = new URL(start.headers.get("location")!);
  const state = authorization.searchParams.get("state");
  const nonce = authorization.searchParams.get("nonce");
  const header = cookie(start, "__Host-courtside-google-oauth")!;
  const headers = { cookie: header.split(";")[0] };
  const claims = await fixtures.verifyIdToken("");
  fixtures.verifyIdToken.mockClear().mockResolvedValue({ ...claims, nonce });
  return { authorization, callback: `callback?code=provider-code&state=${state}`, headers, header, next };
}

describe("Google OAuth", () => {
  it("fails closed for every endpoint when OAuth is unconfigured", async () => {
    const { get, post } = await fixture(false);
    await failure(await get("start"), 503, "OAUTH_NOT_CONFIGURED");
    const callback = await get("callback");
    expect(cookie(callback, "__Host-courtside-google-oauth")).toContain("Max-Age=0");
    await failure(callback, 503, "OAUTH_NOT_CONFIGURED");
    await failure(await post("mobile", {}), 503, "OAUTH_NOT_CONFIGURED");
    await failure(await post("complete", {}), 503, "OAUTH_NOT_CONFIGURED");
  });

  it.each(["//evil.test", "https://evil.test", "/\\evil.test", "/%5cevil.test", "/api/v1/me",
    "/a/../api", "/a/..//evil.test", "/%61pi/v1/me", "/%2f%2fevil.test", "/\n/evil.test"])("rejects unsafe next %j", async (next) => {
    const { get } = await fixture();
    await failure(await get(`start?next=${encodeURIComponent(next)}`), 400, "VALIDATION_ERROR");
  });

  it("sends an S256 challenge, verifies state and nonce, and creates no account before onboarding", async () => {
    const f = await fixture();
    const { authorization, callback, headers, header, next } = await web(f);
    expect(authorization.origin + authorization.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(authorization.searchParams)).toMatchObject({
      client_id: config.clientId, redirect_uri: config.redirectUri, response_type: "code",
      scope: "openid email profile", code_challenge_method: "S256", prompt: "select_account",
      state: expect.stringMatching(/^[\w-]{43}$/), nonce: expect.stringMatching(/^[\w-]{43}$/),
    });
    expect(header).toContain("; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=600");
    const response = await f.get(callback, headers);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${origin}/onboarding/google?next=${encodeURIComponent(next)}`);
    expect(cookie(response, "__Host-courtside-google-oauth")).toContain("Max-Age=0");
    expect(cookie(response, "__Host-courtside-google-onboarding")).toContain("Max-Age=900");
    expect(f.exchangeCode).toHaveBeenCalledWith({
      code: "provider-code", codeVerifier: expect.stringMatching(/^[\w-]{43}$/), redirectUri: config.redirectUri,
    });
    const { codeVerifier } = f.exchangeCode.mock.calls[0][0];
    expect(authorization.searchParams.get("code_challenge"))
      .toBe(createHash("sha256").update(codeVerifier).digest("base64url"));
    expect(await f.store.getUserByEmail(email)).toBeNull();
    await failure(await f.get(callback, headers), 400, "OAUTH_STATE_INVALID");
  });

  it("rejects missing and invalid state without contacting Google, and rejects a nonce mismatch", async () => {
    const f = await fixture();
    const { callback, headers } = await web(f);
    await failure(await f.get(callback), 400, "OAUTH_STATE_INVALID");
    await failure(await f.get("callback?code=provider-code", headers), 400, "OAUTH_STATE_INVALID");
    await failure(await f.get("callback?code=provider-code&state=wrong", headers), 400, "OAUTH_STATE_INVALID");
    expect(f.exchangeCode).not.toHaveBeenCalled();
    const claims = await f.verifyIdToken("");
    f.verifyIdToken.mockResolvedValue({ ...claims, nonce: "wrong" });
    await failure(await f.get(callback, headers), 401, "OAUTH_TOKEN_INVALID");
  });

  it("signs an existing Google user in via cookie even if their Google email changed", async () => {
    const f = await fixture();
    const account = await f.store.register({
      email: "original@example.test", name: null, passwordHash: null, role: "player", isMinor: false,
    });
    await f.store.linkAccount({ userId: account.id, type: "oauth", provider: "google", providerAccountId: sub });
    const { callback, headers, next } = await web(f);
    const response = await f.get(callback, headers);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${origin}${next}`);
    const session = cookie(response, sessionCookieName)!;
    expect(await (await f.me({ cookie: session.split(";")[0] })).json()).toMatchObject({ id: account.id });
    expect(await f.store.getUserByEmail(email)).toBeNull();
  });

  it.each([false, true])("redirects an API-only callback to the trusted Web origin (linked: %s)", async (linked) => {
    const webOrigin = "https://web.example.test";
    const f = await fixture(true, linked
      ? { allowedOrigins: ["https://other.example.test", webOrigin], googleWebOrigin: webOrigin }
      : { allowedOrigins: [webOrigin] });
    if (linked) {
      const account = await f.store.register({ email, name: null, passwordHash: null, role: "player", isMinor: false });
      await f.store.linkAccount({ userId: account.id, type: "oauth", provider: "google", providerAccountId: sub });
    }
    const { authorization, callback, headers, next } = await web(f);
    expect(authorization.searchParams.get("redirect_uri")).toBe(config.redirectUri);
    const response = await f.get(callback, headers);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(linked
      ? `${webOrigin}${next}` : `${webOrigin}/onboarding/google?next=${encodeURIComponent(next)}`);
  });

  it.each(["https://untrusted.example.test", "https://web.example.test/other", "https://user@web.example.test"])(
    "rejects an invalid configured Web origin %j",
    async (googleWebOrigin) => {
      await expect(fixture(true, { allowedOrigins: ["https://web.example.test"], googleWebOrigin }))
        .rejects.toThrow("GOOGLE_WEB_ORIGIN must be a trusted origin");
    },
  );

  it.each([false, true])("defaults web sign-in to the signed-in home (linked: %s)", async (linked) => {
    const webOrigin = "https://web.example.test";
    const redirectUri = `${webOrigin}/api/v1/auth/google/callback`;
    const f = await fixture(true, { allowedOrigins: [webOrigin], redirectUri });
    if (linked) {
      const account = await f.store.register({ email, name: null, passwordHash: null, role: "player", isMinor: false });
      await f.store.linkAccount({ userId: account.id, type: "oauth", provider: "google", providerAccountId: sub });
    }
    const { authorization, callback, headers } = await web(f, "");
    expect(authorization.searchParams.get("redirect_uri")).toBe(redirectUri);
    const response = await f.get(callback, headers);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${webOrigin}${linked ? "/home" : "/onboarding/google"}`);
    if (!linked) {
      const onboarding = cookie(response, "__Host-courtside-google-onboarding")!.split(";")[0];
      const completed = await f.post("complete", { ...complete, transport: "cookie" }, { origin: webOrigin, cookie: onboarding });
      expect(completed.status).toBe(201);
      expect(await completed.json()).toMatchObject({ next: "/home" });
    }
  });

  it("links an authoritative Google email to its verified password account and issues a bearer session", async () => {
    const { post, store, me, verifyIdToken } = await fixture();
    const account = await store.register({
      email, name: null, passwordHash: "existing-password-hash", role: "player", isMinor: false,
    });
    await store.updateUser({ id: account.id, emailVerified: new Date() });
    const claims = await verifyIdToken("");
    verifyIdToken.mockResolvedValue({ ...claims, aud: "native-client" });
    const response = await post("mobile", { idToken: "provider-id-token" });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ status: "authenticated", transport: "bearer", session: { csrfToken: null } });
    expect(await (await me({ authorization: `Bearer ${body.accessToken}` })).json()).toMatchObject({ id: account.id });
    expect(await store.getUserByAccount("google", sub)).toMatchObject({ id: account.id });
    expect((await store.getUserByEmail(email))?.passwordHash).toBe("existing-password-hash");
  });

  it("does not link an unverified Google email or an unverified password account", async () => {
    const f = await fixture();
    await f.store.register({ email, name: null, passwordHash: "local-hash", role: "player", isMinor: false });
    const { callback, headers } = await web(f);
    const claims = await f.verifyIdToken("");
    f.verifyIdToken.mockResolvedValue({ ...claims, email_verified: false });
    await failure(await f.get(callback, headers), 403, "OAUTH_EMAIL_UNVERIFIED");
    await failure(await f.post("mobile", { idToken: "provider-token" }), 403, "OAUTH_EMAIL_UNVERIFIED");
    f.verifyIdToken.mockResolvedValue({ ...claims, email_verified: true });
    await failure(await f.post("mobile", { idToken: "provider-token" }), 409, "OAUTH_LINK_REQUIRED");
    expect(await f.store.getUserByAccount("google", sub)).toBeNull();
    expect((await f.store.getUserByEmail(email))?.emailVerified).toBeNull();
  });

  it("does not link a third-party email address Google is not authoritative for", async () => {
    const f = await fixture();
    const email = "tennis@example.test";
    await f.store.register({
      email, name: null, passwordHash: "local-hash", role: "player", isMinor: false, emailVerified: new Date(),
    });
    f.verifyIdToken.mockResolvedValue({ ...await f.verifyIdToken(""), email });
    await failure(await f.post("mobile", { idToken: "provider-token" }), 409, "OAUTH_LINK_REQUIRED");
    expect(await f.store.getUserByAccount("google", sub)).toBeNull();
  });

  it.each([{ iss: "https://example.test" }, { aud: "other-client" }, { exp: 0 }, { sub: "" }, { nonce: "wrong" }])(
    "rejects invalid mobile token claims %j",
    async (override) => {
      const f = await fixture();
      f.verifyIdToken.mockResolvedValue({ ...await f.verifyIdToken(""), nonce: "expected", ...override });
      await failure(await f.post("mobile", { idToken: "provider-token", nonce: "expected" }), 401, "OAUTH_TOKEN_INVALID");
      expect(await f.store.getUserByEmail(email)).toBeNull();
    },
  );

  it("accepts allowlisted mobile PKCE but rejects foreign origins, mixed inputs and other redirect URIs", async () => {
    const f = await fixture();
    const input = { code: "provider-code", codeVerifier: verifier, redirectUri };
    await failure(await f.post("mobile", input, { origin: "https://evil.test" }), 403, "FORBIDDEN");
    await failure(await f.post("mobile", { ...input, idToken: "other" }), 400, "VALIDATION_ERROR");
    await failure(await f.post("mobile", { ...input, redirectUri: "https://evil.test/callback" }), 400, "VALIDATION_ERROR");
    expect(f.exchangeCode).not.toHaveBeenCalled();
    const response = await f.post("mobile", input);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ status: "onboarding_required", onboardingToken: expect.any(String), profile });
    expect(f.exchangeCode).toHaveBeenCalledWith(input);
    expect(f.verifyIdToken).toHaveBeenCalledWith("exchanged-id-token");
    expect(await f.store.getUserByEmail(email)).toBeNull();
  });

  it("exchanges native PKCE codes for the configured native audience", async () => {
    const f = await fixture(true, { mobileClientIds: ["native-client"] });
    const input = { code: "provider-code", codeVerifier: verifier, redirectUri };
    const claims = await f.verifyIdToken("");
    await failure(await f.post("mobile", input), 401, "OAUTH_TOKEN_INVALID");
    f.verifyIdToken.mockResolvedValue({ ...claims, aud: "native-client" });
    expect((await f.post("mobile", input)).status).toBe(202);
    expect(f.exchangeCode).toHaveBeenLastCalledWith({ ...input, clientId: "native-client" });
  });

  it("rate-limits the Google routes independently and still clears state on a limited callback", async () => {
    const f = await fixture(true, { perIp: 1 });
    const { callback, headers } = await web(f);
    await failure(await f.get("start"), 429, "RATE_LIMITED");
    expect((await f.get(callback, headers)).status).toBe(302);
    const limited = await f.get(callback, headers);
    expect(cookie(limited, "__Host-courtside-google-oauth")).toContain("Max-Age=0");
    await failure(limited, 429, "RATE_LIMITED");
    expect((await f.post("mobile", { idToken: "provider-token" })).status).toBe(202);
    await failure(await f.post("mobile", { idToken: "provider-token" }), 429, "RATE_LIMITED");
    await failure(await f.post("complete", {}), 400, "VALIDATION_ERROR");
    await failure(await f.post("complete", {}), 429, "RATE_LIMITED");
  });

  it.each([["player", 22, false], ["player", 16, true], ["coach", 22, false]] as const)(
    "creates a passwordless %s aged %i only after completing onboarding", async (role, age, isMinor) => {
      const { post, store, me } = await fixture();
      const mobile = await post("mobile", { idToken: "provider-token" });
      expect(mobile.status).toBe(202);
      const { onboardingToken } = await mobile.json();
      const input = { ...complete, role, dateOfBirth: `${currentYear - age}-01-01`, transport: "bearer", onboardingToken };
      const response = await post("complete", input);
      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body).toMatchObject({ transport: "bearer", next: "/", session: { account: { email, roles: [role], isMinor } } });
      expect(await store.getUserByEmail(email)).toMatchObject({
        passwordHash: null, ageScreenedAt: expect.any(Date), emailVerified: expect.any(Date),
      });
      expect(await store.getUserByAccount("google", sub)).toMatchObject({ email });
      expect((await me({ authorization: `Bearer ${body.accessToken}` })).status).toBe(200);
      await failure(await post("complete", input), 409, "OAUTH_LINK_REQUIRED");
    },
  );

  it("enforces age and terms without creating accounts or allowing transport substitution", async () => {
    const { post, store } = await fixture();
    const { onboardingToken } = await (await post("mobile", { idToken: "provider-token" })).json();
    const bearer = { ...complete, transport: "bearer", onboardingToken };
    await failure(await post("complete", { ...bearer, acceptTerms: undefined }), 400, "VALIDATION_ERROR");
    await failure(await post("complete", { ...bearer, acceptTerms: false }), 400, "VALIDATION_ERROR");
    await failure(await post("complete", { ...bearer, dateOfBirth: `${currentYear - 10}-01-01` }), 403, "AGE_INELIGIBLE");
    await failure(await post("complete", { ...bearer, role: "coach", dateOfBirth: `${currentYear - 16}-01-01` }), 403, "ROLE_INELIGIBLE");
    await failure(await post("complete", { ...bearer, onboardingToken: "invalid" }), 400, "OAUTH_ONBOARDING_INVALID");
    await failure(await post("complete", { ...complete, transport: "cookie" }, {
      origin, cookie: `__Host-courtside-google-onboarding=${onboardingToken}`,
    }), 400, "OAUTH_ONBOARDING_INVALID");
    expect(await store.getUserByEmail(email)).toBeNull();
  });

  it("requires a trusted origin for web completion and replaces the onboarding cookie with a session", async () => {
    const f = await fixture();
    const { callback, headers, next } = await web(f);
    const pending = await f.get(callback, headers);
    const value = cookie(pending, "__Host-courtside-google-onboarding")!.split(";")[0];
    const input = { ...complete, transport: "cookie", name: "Chosen name" };
    await failure(await f.post("complete", input, { cookie: value }), 403, "CSRF_INVALID");
    const response = await f.post("complete", input, { origin, cookie: value });
    expect(response.status).toBe(201);
    expect(cookie(response, "__Host-courtside-google-onboarding")).toContain("Max-Age=0");
    const token = cookie(response, sessionCookieName)!.split(";")[0];
    const body = await response.json();
    expect(body).toMatchObject({
      transport: "cookie", next, session: { csrfToken: expect.any(String), account: { name: "Chosen name" } },
    });
    expect(body).not.toHaveProperty("accessToken");
    expect((await f.me({ cookie: token })).status).toBe(200);
  });
});
