import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiServer } from "../../src/app.js";
import type { GoogleCodeExchange } from "../../src/auth/google-provider.js";
import { loginCsrfCookieName, sessionCookieName } from "../../src/auth/session.js";
import { MemoryAuthStore } from "../../src/db/memory-store.js";

const origin = "https://courtside.example.test";
const expoOrigin = "http://localhost:8081";
const authSecret = randomBytes(32).toString("base64url");
const redirectUri = "com.example.courtside:/oauth";
const nativeClient = "native-client.apps.googleusercontent.com";
const nativeRedirectUri = "com.googleusercontent.apps.native-client:/oauth";
const config = {
  clientId: "web-client",
  clientSecret: randomBytes(32).toString("base64url"),
  redirectUri: `${origin}/api/v1/auth/google/callback`,
  mobileClientIds: ["web-client", nativeClient],
  mobileRedirectUris: [redirectUri, nativeRedirectUri],
};
const email = "courtside-test@gmail.com";
const profile = { email, name: "Tennis Player", image: null };
const sub = "google-test-subject";
const currentYear = new Date().getUTCFullYear();
const complete = { role: "player", dateOfBirth: `${currentYear - 22}-01-01`, acceptedTerms: true };
const mobileInput = { mode: "id_token", idToken: "provider-token", nonce: "mobile-nonce" };
const verifier = "v".repeat(43);
let server: Server;

async function fixture(configured = true, options: {
  perIp?: number; allowedOrigins?: string[]; redirectUri?: string;
  origin?: string;
} = {}) {
  const store = new MemoryAuthStore();
  const verifyIdToken = vi.fn<(token: string) => Promise<Record<string, unknown>>>(async () => ({
    iss: "https://accounts.google.com", aud: "web-client", exp: Math.floor(Date.now() / 1000) + 600,
    sub, email, email_verified: true, name: profile.name, nonce: mobileInput.nonce,
  }));
  const exchangeCode = vi.fn<(input: GoogleCodeExchange) => Promise<string>>(async () => "exchanged-id-token");
  server = createApiServer({
    store, origin: options.origin ?? origin, authSecret, allowedOrigins: options.allowedOrigins,
    googleOAuth: configured ? { config: { ...config,
      redirectUri: options.redirectUri ?? `${options.origin ?? origin}/api/v1/auth/google/callback` },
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
  const visibility = (accessToken: string) => fetch(`${base}/leaderboards/me/visibility`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  async function csrf(browserOrigin = origin) {
    const response = await fetch(`${base}/auth/csrf`, { headers: { origin: browserOrigin } });
    expect(response.status).toBe(200);
    const { csrfToken } = await response.json();
    return { origin: browserOrigin, cookie: cookie(response, loginCsrfCookieName)!.split(";")[0], "x-csrf-token": csrfToken as string };
  }
  return { store, verifyIdToken, exchangeCode, get, post, me, csrf, visibility };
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

async function web(fixtures: Awaited<ReturnType<typeof fixture>>, returnTo = "/match?from=home") {
  const start = await fixtures.get(returnTo ? `start?returnTo=${encodeURIComponent(returnTo)}` : "start");
  expect(start.status).toBe(302);
  const authorization = new URL(start.headers.get("location")!);
  const state = authorization.searchParams.get("state");
  const nonce = authorization.searchParams.get("nonce");
  const header = cookie(start, "__Host-courtside-google-oauth")!;
  const headers = { cookie: header.split(";")[0] };
  const claims = await fixtures.verifyIdToken("");
  fixtures.verifyIdToken.mockClear().mockResolvedValue({ ...claims, nonce });
  return { authorization, callback: `callback?code=provider-code&state=${state}`, headers, header, returnTo };
}

describe("Google OAuth", () => {
  it("fails closed when OAuth is unconfigured and does not complete without a pending token", async () => {
    const { get, post } = await fixture(false);
    await failure(await get("start"), 503, "GOOGLE_OAUTH_NOT_CONFIGURED");
    const callback = await get("callback");
    expect(cookie(callback, "__Host-courtside-google-oauth")).toContain("Max-Age=0");
    await failure(callback, 503, "GOOGLE_OAUTH_NOT_CONFIGURED");
    await failure(await post("mobile", {}), 503, "GOOGLE_OAUTH_NOT_CONFIGURED");
    await failure(await post("complete", { ...complete, transport: "bearer", pendingToken: "invalid" }), 400, "PENDING_TOKEN_INVALID");
  });

  it.each(["//evil.test", "https://evil.test", "/\\evil.test", "/%5cevil.test", "/api/v1/me",
    "/a/../api", "/a/..//evil.test", "/%61pi/v1/me", "/%2f%2fevil.test", "/\n/evil.test"])("rejects unsafe returnTo %j", async (returnTo) => {
    const { get } = await fixture();
    await failure(await get(`start?returnTo=${encodeURIComponent(returnTo)}`), 400, "VALIDATION_ERROR");
  });

  it("sends an S256 challenge, verifies state and nonce, and creates no account before onboarding", async () => {
    const f = await fixture();
    const { authorization, callback, headers, header } = await web(f);
    expect(authorization.origin + authorization.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(authorization.searchParams)).toMatchObject({
      client_id: config.clientId, redirect_uri: config.redirectUri, response_type: "code",
      scope: "openid email profile", code_challenge_method: "S256", prompt: "select_account",
      state: expect.stringMatching(/^[\w-]{43}$/), nonce: expect.stringMatching(/^[\w-]{43}$/),
    });
    expect(header).toContain("; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=600");
    const response = await f.get(callback, headers);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${origin}/auth/google/complete`);
    expect(cookie(response, "__Host-courtside-google-oauth")).toContain("Max-Age=0");
    expect(cookie(response, "__Host-courtside-google-pending")).toContain("Max-Age=600");
    expect(f.exchangeCode).toHaveBeenCalledWith({
      code: "provider-code", codeVerifier: expect.stringMatching(/^[\w-]{43}$/), redirectUri: config.redirectUri,
    });
    const { codeVerifier } = f.exchangeCode.mock.calls[0][0];
    expect(authorization.searchParams.get("code_challenge"))
      .toBe(createHash("sha256").update(codeVerifier).digest("base64url"));
    expect(Buffer.from(header.split("=")[1].split(";")[0], "base64url").includes(codeVerifier)).toBe(false);
    expect(await f.store.getUserByEmail(email)).toBeNull();
    await failure(await f.get(callback, headers), 400, "OAUTH_STATE_INVALID");
  });

  it("rejects modified and expired transaction cookies before exchanging a code", async () => {
    const f = await fixture();
    const { callback, headers } = await web(f);
    const [key, value] = headers.cookie.split("=");
    await failure(await f.get(callback, { cookie: `${key}=${value[0] === "A" ? "B" : "A"}${value.slice(1)}` }),
      400, "OAUTH_STATE_INVALID");
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 600_000);
    try {
      await failure(await f.get(callback, headers), 400, "OAUTH_STATE_INVALID");
    } finally {
      clock.mockRestore();
    }
    expect(f.exchangeCode).not.toHaveBeenCalled();
  });

  it("accepts the documented returnTo length and rejects one character beyond it", async () => {
    const f = await fixture();
    const path = `/${"a".repeat(2047)}`;
    const { callback, headers } = await web(f, path);
    expect((await f.get(callback, headers)).status).toBe(302);
    await failure(await f.get(`start?returnTo=${path}a`), 400, "VALIDATION_ERROR");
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
    await failure(await f.get(callback, headers), 400, "OAUTH_CODE_EXCHANGE_FAILED");
  });

  it.each(["", "&error=access_denied"])("fails valid-state callbacks without a provider code (%s)", async (error) => {
    const f = await fixture();
    const { authorization, headers } = await web(f);
    const callback = `callback?state=${authorization.searchParams.get("state")}${error}`;
    await failure(await f.get(callback, headers), 400, "OAUTH_CODE_EXCHANGE_FAILED");
    expect(f.exchangeCode).not.toHaveBeenCalled();
    await failure(await f.get(callback, headers), 400, "OAUTH_STATE_INVALID");
  });

  it("signs an existing Google user in via cookie even if their Google email changed", async () => {
    const f = await fixture();
    const account = await f.store.register({
      email: "original@example.test", name: null, passwordHash: null, role: "player", isMinor: false,
    });
    await f.store.linkAccount({ userId: account.id, type: "oauth", provider: "google", providerAccountId: sub });
    const { callback, headers, returnTo } = await web(f);
    const response = await f.get(callback, headers);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${origin}${returnTo}`);
    const session = cookie(response, sessionCookieName)!;
    expect(await (await f.me({ cookie: session.split(";")[0] })).json()).toMatchObject({ id: account.id });
    expect(await f.store.getUserByEmail(email)).toBeNull();
  });

  it.each([false, true])("redirects an API-only callback to the trusted Web origin (linked: %s)", async (linked) => {
    const webOrigin = "https://web.example.test";
    const redirectUri = `${webOrigin}/api/v1/auth/google/callback`;
    const f = await fixture(true, { allowedOrigins: [expoOrigin, webOrigin], redirectUri });
    if (linked) {
      const account = await f.store.register({ email, name: null, passwordHash: null, role: "player", isMinor: false });
      await f.store.linkAccount({ userId: account.id, type: "oauth", provider: "google", providerAccountId: sub });
    }
    const { authorization, callback, headers, returnTo } = await web(f);
    expect(authorization.searchParams.get("redirect_uri")).toBe(redirectUri);
    const response = await f.get(callback, headers);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(linked
      ? `${webOrigin}${returnTo}` : `${webOrigin}/auth/google/complete`);
  });

  it("keeps the localhost Web origin when Expo is trusted for CORS but no Web origin is configured", async () => {
    const localOrigin = "http://localhost:3000";
    const f = await fixture(true, { origin: localOrigin, allowedOrigins: [expoOrigin] });
    const { callback, headers } = await web(f, "");
    const response = await f.get(callback, headers);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${localOrigin}/auth/google/complete`);
  });

  it.each(["https://untrusted.example.test", "https://web.example.test/#fragment", "https://user@web.example.test"])(
    "rejects an invalid configured Web callback %j",
    async (redirectUri) => {
      await expect(fixture(true, { allowedOrigins: ["https://web.example.test"], redirectUri }))
        .rejects.toThrow("GOOGLE_OAUTH_REDIRECT_URI must use a trusted origin");
    },
  );

  it("defaults web sign-in to the Web origin root", async () => {
    const webOrigin = "https://web.example.test";
    const redirectUri = `${webOrigin}/api/v1/auth/google/callback`;
    const f = await fixture(true, { allowedOrigins: [webOrigin], redirectUri });
    const account = await f.store.register({ email, name: null, passwordHash: null, role: "player", isMinor: false });
    await f.store.linkAccount({ userId: account.id, type: "oauth", provider: "google", providerAccountId: sub });
    const { authorization, callback, headers } = await web(f, "");
    expect(authorization.searchParams.get("redirect_uri")).toBe(redirectUri);
    const response = await f.get(callback, headers);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${webOrigin}/`);
  });

  it("links a verified Google email to its verified password account and issues a bearer session", async () => {
    const { post, store, me, verifyIdToken } = await fixture();
    const account = await store.register({
      email, name: null, passwordHash: "existing-password-hash", role: "player", isMinor: false,
    });
    await store.updateUser({ id: account.id, emailVerified: new Date() });
    const claims = await verifyIdToken("");
    verifyIdToken.mockResolvedValue({ ...claims, aud: nativeClient });
    const response = await post("mobile", mobileInput);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ transport: "bearer", accessToken: expect.any(String), session: expect.objectContaining({ csrfToken: null }) });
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
    await failure(await f.get(callback, headers), 400, "GOOGLE_EMAIL_UNVERIFIED");
    f.verifyIdToken.mockResolvedValue({ ...claims, email_verified: false, nonce: mobileInput.nonce });
    await failure(await f.post("mobile", mobileInput), 400, "GOOGLE_EMAIL_UNVERIFIED");
    f.verifyIdToken.mockResolvedValue({ ...claims, email_verified: true, nonce: mobileInput.nonce });
    await failure(await f.post("mobile", mobileInput), 409, "ACCOUNT_LINK_REQUIRED");
    const retry = await web(f);
    const response = await f.get(retry.callback, retry.headers);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${origin}/sign-in?error=ACCOUNT_LINK_REQUIRED`);
    expect(cookie(response, sessionCookieName)).toBeUndefined();
    expect(await f.store.getUserByAccount("google", sub)).toBeNull();
    expect((await f.store.getUserByEmail(email))?.emailVerified).toBeNull();
  });

  it("links a matching verified account by normalized email on the web", async () => {
    const f = await fixture();
    const email = "tennis@example.test";
    const account = await f.store.register({
      email, name: null, passwordHash: "local-hash", role: "player", isMinor: false, emailVerified: new Date(),
    });
    f.verifyIdToken.mockResolvedValue({ ...await f.verifyIdToken(""), email: email.toUpperCase() });
    const { callback, headers, returnTo } = await web(f);
    const response = await f.get(callback, headers);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${origin}${returnTo}`);
    expect(await f.store.getUserByAccount("google", sub)).toMatchObject({ id: account.id });
  });

  it.each([{ iss: "https://example.test" }, { aud: "other-client" }, { exp: 0 }, { sub: "" }, { nonce: "wrong" }])(
    "rejects invalid mobile token claims %j",
    async (override) => {
      const f = await fixture();
      f.verifyIdToken.mockResolvedValue({ ...await f.verifyIdToken(""), ...override });
      await failure(await f.post("mobile", mobileInput), 400, "GOOGLE_TOKEN_INVALID");
      expect(await f.store.getUserByEmail(email)).toBeNull();
    },
  );

  it("accepts mobile PKCE and rejects foreign origins, mixed inputs, missing ID-token nonce and malformed URIs", async () => {
    const f = await fixture();
    const exchange = { code: "provider-code", codeVerifier: verifier, redirectUri };
    const input = { mode: "pkce", ...exchange };
    await failure(await f.post("mobile", input, { origin: "https://evil.test" }), 400, "VALIDATION_ERROR");
    await failure(await f.post("mobile", { ...input, idToken: "other" }), 400, "VALIDATION_ERROR");
    await failure(await f.post("mobile", { ...input, redirectUri: "/callback" }), 400, "VALIDATION_ERROR");
    await failure(await f.post("mobile", { ...input, redirectUri: `${redirectUri}/` }), 400, "VALIDATION_ERROR");
    await failure(await f.post("mobile", { ...input, redirectUri: ` ${redirectUri}` }), 400, "VALIDATION_ERROR");
    await failure(await f.post("mobile", { ...mobileInput, nonce: undefined }), 400, "VALIDATION_ERROR");
    await failure(await f.post("mobile", { ...mobileInput, idToken: "x".repeat(4097) }), 400, "VALIDATION_ERROR");
    expect(f.exchangeCode).not.toHaveBeenCalled();
    const response = await f.post("mobile", input);
    expect(response.status).toBe(202);
    expect(response.headers.getSetCookie()).toEqual([]);
    const payload = await response.json();
    expect(payload).toEqual({ status: "pending_registration", pendingToken: expect.any(String), expiresAt: expect.any(String), prefill: profile });
    expect(Date.parse(payload.expiresAt) - Date.now()).toBeGreaterThan(0);
    expect(Date.parse(payload.expiresAt) - Date.now()).toBeLessThanOrEqual(600_000);
    expect(f.exchangeCode).toHaveBeenCalledWith(exchange);
    expect(f.verifyIdToken).toHaveBeenCalledWith("exchanged-id-token");
    expect(await f.store.getUserByEmail(email)).toBeNull();
  });

  it("exchanges native PKCE codes for the configured native audience", async () => {
    const f = await fixture();
    const exchange = { code: "provider-code", codeVerifier: verifier, redirectUri: nativeRedirectUri };
    const input = { mode: "pkce", ...exchange };
    const claims = await f.verifyIdToken("");
    await failure(await f.post("mobile", input), 400, "GOOGLE_TOKEN_INVALID");
    f.verifyIdToken.mockResolvedValue({ ...claims, aud: nativeClient });
    expect((await f.post("mobile", input)).status).toBe(202);
    expect(f.exchangeCode).toHaveBeenLastCalledWith({ ...exchange, clientId: nativeClient });
  });

  it("rate-limits the Google routes independently and still clears state on a limited callback", async () => {
    const f = await fixture(true, { perIp: 1 });
    const { callback, headers } = await web(f);
    await failure(await f.get("start"), 429, "RATE_LIMITED");
    expect((await f.get(callback, headers)).status).toBe(302);
    const limited = await f.get(callback, headers);
    expect(cookie(limited, "__Host-courtside-google-oauth")).toContain("Max-Age=0");
    await failure(limited, 429, "RATE_LIMITED");
    const claims = await f.verifyIdToken("");
    f.verifyIdToken.mockResolvedValue({ ...claims, nonce: mobileInput.nonce });
    expect((await f.post("mobile", mobileInput)).status).toBe(202);
    await failure(await f.post("mobile", mobileInput), 429, "RATE_LIMITED");
    await failure(await f.post("complete", {}), 400, "VALIDATION_ERROR");
    await failure(await f.post("complete", {}), 429, "RATE_LIMITED");
  });

  it.each([["player", 22, false], ["player", 16, true], ["coach", 22, false]] as const)(
    "creates a passwordless %s aged %i only after completing onboarding", async (role, age, isMinor) => {
      const { post, store, me, visibility } = await fixture();
      const mobile = await post("mobile", mobileInput);
      expect(mobile.status).toBe(202);
      const { pendingToken } = await mobile.json();
      const input = { ...complete, role, dateOfBirth: `${currentYear - age}-01-01`, transport: "bearer", pendingToken };
      const response = await post("complete", input);
      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body).toEqual({ transport: "bearer", accessToken: expect.any(String),
        session: expect.objectContaining({ account: expect.objectContaining({ email, roles: [role], isMinor }) }) });
      expect(await store.getUserByEmail(email)).toMatchObject({
        passwordHash: null, ageScreenedAt: expect.any(Date), emailVerified: expect.any(Date),
      });
      expect(await store.getUserByEmail(email)).not.toHaveProperty("dateOfBirth");
      expect(body.session.account).not.toHaveProperty("dateOfBirth");
      if (isMinor) {
        expect(await store.getPlayerProfile(body.session.account.id)).toBeNull();
        const response = await visibility(body.accessToken);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ visible: false });
      }
      expect(await store.getUserByAccount("google", sub)).toMatchObject({ email });
      expect((await me({ authorization: `Bearer ${body.accessToken}` })).status).toBe(200);
      await failure(await post("complete", input), 400, "PENDING_TOKEN_INVALID");
    },
  );

  it("enforces age and terms without creating accounts or allowing transport substitution", async () => {
    const { post, store, csrf } = await fixture();
    const { pendingToken } = await (await post("mobile", mobileInput)).json();
    const bearer = { ...complete, transport: "bearer", pendingToken };
    await failure(await post("complete", { ...bearer, acceptedTerms: undefined }), 400, "VALIDATION_ERROR");
    await failure(await post("complete", { ...bearer, acceptedTerms: false }), 400, "VALIDATION_ERROR");
    await failure(await post("complete", { ...bearer, termsVersion: "v".repeat(65) }), 400, "VALIDATION_ERROR");
    await failure(await post("complete", { ...bearer, name: "a".repeat(121) }), 400, "VALIDATION_ERROR");
    await failure(await post("complete", { ...bearer, pendingToken: "x".repeat(2049) }), 400, "VALIDATION_ERROR");
    await failure(await post("complete", { ...bearer, dateOfBirth: `${currentYear - 10}-01-01` }), 403, "AGE_INELIGIBLE");
    await failure(await post("complete", { ...bearer, role: "coach", dateOfBirth: `${currentYear - 16}-01-01` }), 403, "ROLE_INELIGIBLE");
    await failure(await post("complete", { ...bearer, pendingToken: "invalid" }), 400, "PENDING_TOKEN_INVALID");
    const headers = await csrf();
    await failure(await post("complete", { ...complete, transport: "cookie" }, {
      ...headers, cookie: `${headers.cookie}; __Host-courtside-google-pending=${pendingToken}`,
    }), 400, "PENDING_TOKEN_INVALID");
    expect(await store.getUserByEmail(email)).toBeNull();
  });

  it("rejects tampered, revoked and expired pending tokens without creating an account", async () => {
    const { post, store } = await fixture();
    const { pendingToken, expiresAt } = await (await post("mobile", mobileInput)).json();
    const input = { ...complete, transport: "bearer", pendingToken };
    expect(Buffer.from(pendingToken, "base64url").includes(email)).toBe(false);
    await failure(await post("complete", { ...input,
      pendingToken: (pendingToken[0] === "A" ? "B" : "A") + pendingToken.slice(1),
    }), 400, "PENDING_TOKEN_INVALID");
    const second = await (await post("mobile", mobileInput)).json();
    await store.revokeGoogleRegistration(createHash("sha256").update(pendingToken).digest("hex"), new Date(expiresAt));
    await failure(await post("complete", input), 400, "PENDING_TOKEN_INVALID");
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(second.expiresAt));
    try {
      await failure(await post("complete", { ...input, pendingToken: second.pendingToken }), 400, "PENDING_TOKEN_INVALID");
    } finally {
      clock.mockRestore();
    }
    expect(await store.getUserByEmail(email)).toBeNull();
  });

  it("requires a trusted origin and bootstrap CSRF for cookie completion, then starts a session", async () => {
    const f = await fixture();
    const { callback, headers } = await web(f);
    const pending = await f.get(callback, headers);
    const value = cookie(pending, "__Host-courtside-google-pending")!.split(";")[0];
    const input = { ...complete, transport: "cookie", name: "Chosen name", termsVersion: "v1" };
    await failure(await f.post("complete", input, { cookie: value }), 403, "CSRF_INVALID");
    await failure(await f.post("complete", input, { origin, cookie: value }), 403, "CSRF_INVALID");
    const csrfHeaders = await f.csrf();
    const browser = { ...csrfHeaders, cookie: `${value}; ${csrfHeaders.cookie}` };
    await failure(await f.post("complete", input, { ...browser, "x-csrf-token": "wrong" }), 403, "CSRF_INVALID");
    const response = await f.post("complete", input, browser);
    expect(response.status).toBe(201);
    expect(cookie(response, "__Host-courtside-google-pending")).toContain("Max-Age=0");
    const token = cookie(response, sessionCookieName)!.split(";")[0];
    const body = await response.json();
    expect(body).toEqual({ transport: "cookie", session: expect.objectContaining({
      csrfToken: expect.any(String), account: expect.objectContaining({ name: "Chosen name" }),
    }) });
    expect((await f.me({ cookie: token })).status).toBe(200);
  });
});
