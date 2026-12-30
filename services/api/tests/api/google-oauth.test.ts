import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiServer } from "../../src/app.js";
import type { GoogleCodeExchange, GoogleOAuth } from "../../src/auth/google-provider.js";
import { loginCsrfCookieName, sessionCookieName, sessionCsrfToken } from "../../src/auth/session.js";
import { MemoryAuthStore } from "../../src/db/memory-store.js";
import { ApiError } from "../../src/schemas/auth.js";

const origin = "https://courtside.example.test";
const expoOrigin = "http://localhost:8081";
const authSecret = randomBytes(32).toString("base64url");
const oauthCredentialKey = randomBytes(32).toString("base64url");
const redirectUri = "com.example.courtside:/oauth";
const nativeRedirectUri = "com.googleusercontent.apps.native-client:/oauth";
const webConfig = {
  clientId: "web-client",
  clientSecret: randomBytes(32).toString("base64url"),
  redirectUri: `${origin}/api/v1/auth/google/callback`,
};
const mobileConfig = {
  ios: { clientId: "native-ios", redirectUris: [redirectUri] },
  idTokenAudiences: { ios: "native-ios", android: webConfig.clientId },
};
const email = "courtside-test@gmail.com";
const profile = { email, name: "Tennis Player", image: null };
const sub = "google-test-subject";
const currentYear = new Date().getUTCFullYear();
const complete = { role: "player", dateOfBirth: `${currentYear - 22}-01-01`, acceptedTerms: true, termsVersion: "v1" };
const mobileInput = { mode: "id_token", platform: "ios", idToken: "provider-token" };
const verifier = "v".repeat(43);
let server: Server;

async function fixture(configured = true, options: {
  perIp?: number; allowedOrigins?: string[]; redirectUri?: string;
  origin?: string; termsVersion?: string; credentialKey?: string | null; sandbox?: boolean;
} = {}) {
  const store = new MemoryAuthStore();
  const claims = () => ({
    iss: "https://accounts.google.com", aud: "web-client", exp: Math.floor(Date.now() / 1000) + 600,
    iat: Math.floor(Date.now() / 1000), sub, email, email_verified: true, name: profile.name,
  });
  const verifyIdToken = vi.fn<(token: string) => Promise<Record<string, unknown>>>(async () => claims());
  const exchangeCode = vi.fn<(input: GoogleCodeExchange) => Promise<string>>(async () => "exchanged-id-token");
  const oauthConfig: GoogleOAuth["config"] = { mobile: mobileConfig, web: { ...webConfig,
    redirectUri: options.redirectUri ?? `${options.origin ?? origin}/api/v1/auth/google/callback` } };
  server = createApiServer({
    store, origin: options.origin ?? origin, authSecret, allowedOrigins: options.allowedOrigins,
    googleTermsVersion: options.termsVersion ?? complete.termsVersion,
    googleOAuthCredentialKey: options.credentialKey === null ? undefined : options.credentialKey ?? oauthCredentialKey,
    googleOAuthSandbox: options.sandbox,
    googleOAuth: configured ? { config: oauthConfig, exchangeCode, verifyIdToken } : null,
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
  const health = () => fetch(`${base}/health`);
  const visibility = (accessToken: string) => fetch(`${base}/leaderboards/me/visibility`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  async function csrf(browserOrigin = origin) {
    const response = await fetch(`${base}/auth/csrf`, { headers: { origin: browserOrigin } });
    expect(response.status).toBe(200);
    const { csrfToken } = await response.json();
    return { origin: browserOrigin, cookie: cookie(response, loginCsrfCookieName)!.split(";")[0], "x-csrf-token": csrfToken as string };
  }
  async function mobileTransaction<T extends "id_token" | "pkce">(
    mode: T, platform: "ios" | "android" = "ios", headers?: Record<string, string>,
  ) {
    const response = await post("mobile/start", { mode, platform, ...(headers && { intent: "link" }) }, headers);
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([]);
    const result = await response.json();
    expect(result).toEqual({ nonce: expect.stringMatching(/^[\w-]{43}$/), expiresAt: expect.any(String) });
    expect(Date.parse(result.expiresAt) - Date.now()).toBeGreaterThan(0);
    expect(Date.parse(result.expiresAt) - Date.now()).toBeLessThanOrEqual(600_000);
    verifyIdToken.mockResolvedValue({ ...claims(), aud: mobileConfig.idTokenAudiences[platform], nonce: result.nonce });
    return { mode, platform, nonce: result.nonce as string };
  }
  async function mobile() {
    return post("mobile", { ...mobileInput, ...await mobileTransaction("id_token") });
  }
  async function existingAccount(address: string) {
    const account = await store.register({ email: address, name: null, passwordHash: "local", role: "player", isMinor: false });
    const sessionToken = randomBytes(32).toString("base64url");
    await store.createSession({ sessionToken, userId: account.id, expires: new Date(Date.now() + 600_000) });
    const browser = { cookie: `${sessionCookieName}=${sessionToken}`, origin,
      "x-csrf-token": sessionCsrfToken(sessionToken) };
    return { account, browser, sessionToken, bearer: { authorization: `Bearer ${sessionToken}` } };
  }
  return { store, verifyIdToken, exchangeCode, oauthConfig, get, post, me, health, csrf, visibility, mobileTransaction, mobile, existingAccount };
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

async function web(fixtures: Awaited<ReturnType<typeof fixture>>, returnTo = "/match?from=home", browser?: Record<string, string>) {
  const params = new URLSearchParams();
  if (returnTo) params.set("returnTo", returnTo);
  const start = browser
    ? await fixtures.post("link/start", returnTo ? { returnTo } : undefined, browser)
    : await fixtures.get(`start?${params}`);
  expect(start.status).toBe(browser ? 200 : 302);
  const authorization = new URL(browser ? (await start.json()).authorizationUrl : start.headers.get("location")!);
  const state = authorization.searchParams.get("state");
  const nonce = authorization.searchParams.get("nonce");
  const header = cookie(start, "__Host-courtside-google-oauth")!;
  const headers = { cookie: [header.split(";")[0], browser?.cookie].filter(Boolean).join("; ") };
  const claims = await fixtures.verifyIdToken("");
  fixtures.verifyIdToken.mockClear().mockResolvedValue({ ...claims, nonce });
  return { authorization, callback: `callback?code=provider-code&state=${state}`, headers, header, returnTo };
}

describe("Google OAuth", () => {
  it.each([null, "", "not-a-key", "A".repeat(43)])("keeps the API healthy but disables OAuth with key %j", async (credentialKey) => {
    vi.stubEnv("GOOGLE_OAUTH_CREDENTIAL_KEY", undefined);
    try {
      const { health, get, post, exchangeCode, verifyIdToken } = await fixture(true, { credentialKey });
      expect((await health()).status).toBe(200);
      await failure(await get("start"), 503, "GOOGLE_OAUTH_NOT_CONFIGURED");
      const callback = await get("callback");
      expect(cookie(callback, "__Host-courtside-google-oauth")).toContain("Max-Age=0");
      await failure(callback, 503, "GOOGLE_OAUTH_NOT_CONFIGURED");
      for (const path of ["mobile", "mobile/start", "link", "link/start", "complete"]) {
        await failure(await post(path, {}), 503, "GOOGLE_OAUTH_NOT_CONFIGURED");
      }
      expect(exchangeCode).not.toHaveBeenCalled();
      expect(verifyIdToken).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("allows AUTH_SECRET fallback in explicit sandbox mode when the key is unset", async () => {
    vi.stubEnv("GOOGLE_OAUTH_CREDENTIAL_KEY", undefined);
    try {
      const { get } = await fixture(true, { credentialKey: null, sandbox: true });
      expect((await get("start")).status).toBe(302);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("fails closed when OAuth is unconfigured and does not complete without a pending token", async () => {
    const { get, post } = await fixture(false);
    await failure(await get("start"), 503, "GOOGLE_OAUTH_NOT_CONFIGURED");
    const callback = await get("callback");
    expect(cookie(callback, "__Host-courtside-google-oauth")).toContain("Max-Age=0");
    await failure(callback, 503, "GOOGLE_OAUTH_NOT_CONFIGURED");
    await failure(await post("mobile", {}), 503, "GOOGLE_OAUTH_NOT_CONFIGURED");
    await failure(await post("mobile/start", {}), 503, "GOOGLE_OAUTH_NOT_CONFIGURED");
    await failure(await post("link", {}), 503, "GOOGLE_OAUTH_NOT_CONFIGURED");
    await failure(await post("link/start", {}), 503, "GOOGLE_OAUTH_NOT_CONFIGURED");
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
      client_id: webConfig.clientId, redirect_uri: webConfig.redirectUri, response_type: "code",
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
      code: "provider-code", codeVerifier: expect.stringMatching(/^[\w-]{43}$/), redirectUri: webConfig.redirectUri,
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
    await failure(await f.get(callback, headers), 400, "GOOGLE_TOKEN_INVALID");
  });

  it.each(["", "&error=server_error", `&error=${"x".repeat(129)}`])("fails invalid provider callbacks (%s)", async (error) => {
    const f = await fixture();
    const { authorization, headers } = await web(f);
    const callback = `callback?state=${authorization.searchParams.get("state")}${error}`;
    await failure(await f.get(callback, headers), 400, "OAUTH_CODE_EXCHANGE_FAILED");
    expect(f.exchangeCode).not.toHaveBeenCalled();
    await failure(await f.get(callback, headers), 400, "OAUTH_STATE_INVALID");
  });

  it("redirects valid-state consent denial and clears the transaction cookie", async () => {
    const f = await fixture();
    const { authorization, headers } = await web(f);
    const callback = `callback?state=${authorization.searchParams.get("state")}&error=access_denied`;
    const response = await f.get(callback, headers);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${origin}/sign-in?error=OAUTH_CANCELLED`);
    expect(cookie(response, "__Host-courtside-google-oauth")).toContain("Max-Age=0");
    expect(cookie(response, sessionCookieName)).toBeUndefined();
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

  it("issues a bearer session only after the Google subject is linked", async () => {
    const { store, mobile, me } = await fixture();
    const account = await store.register({
      email, name: null, passwordHash: "existing-password-hash", role: "player", isMinor: false,
    });
    await store.updateUser({ id: account.id, emailVerified: new Date() });
    await failure(await mobile(), 409, "ACCOUNT_LINK_REQUIRED");
    expect(await store.getUserByAccount("google", sub)).toBeNull();
    await store.linkAccount({ provider: "google", type: "oauth", providerAccountId: sub, userId: account.id });
    const response = await mobile();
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
    const unverified = await f.get(callback, headers);
    expect(unverified.status).toBe(302);
    expect(unverified.headers.get("location")).toBe(`${origin}/sign-in?error=ACCOUNT_LINK_REQUIRED`);
    expect(cookie(unverified, sessionCookieName)).toBeUndefined();
    const input = { ...mobileInput, ...await f.mobileTransaction("id_token") };
    const mobileClaims = await f.verifyIdToken("");
    f.verifyIdToken.mockResolvedValueOnce({ ...mobileClaims, email_verified: false });
    await failure(await f.post("mobile", input), 409, "ACCOUNT_LINK_REQUIRED");
    await failure(await f.post("mobile", input), 400, "GOOGLE_TOKEN_INVALID");
    f.verifyIdToken.mockResolvedValue({ ...claims, email_verified: true });
    const retry = await web(f);
    const response = await f.get(retry.callback, retry.headers);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${origin}/sign-in?error=ACCOUNT_LINK_REQUIRED`);
    expect(cookie(response, sessionCookieName)).toBeUndefined();
    expect(await f.store.getUserByAccount("google", sub)).toBeNull();
    expect((await f.store.getUserByEmail(email))?.emailVerified).toBeNull();
  });

  it("rejects an unverified Google email before issuing sessions or pending registrations", async () => {
    const f = await fixture();
    const input = { ...mobileInput, ...await f.mobileTransaction("id_token") };
    f.verifyIdToken.mockResolvedValueOnce({ ...await f.verifyIdToken(""), email_verified: false });
    await failure(await f.post("mobile", input), 400, "GOOGLE_EMAIL_UNVERIFIED");
    expect(await f.store.getUserByEmail(email)).toBeNull();
    const existing = await f.existingAccount(email);
    await f.store.linkAccount({ provider: "google", providerAccountId: sub, userId: existing.account.id, type: "oauth" });
    const flow = await web(f);
    f.verifyIdToken.mockResolvedValueOnce({ ...await f.verifyIdToken(""), aud: webConfig.clientId, email_verified: false });
    const refused = await f.get(flow.callback, flow.headers);
    expect(cookie(refused, sessionCookieName)).toBeUndefined();
    await failure(refused, 400, "GOOGLE_EMAIL_UNVERIFIED");
  });

  it("does not link a matching verified account by normalized email on the web", async () => {
    const f = await fixture();
    const email = "tennis@example.test";
    await f.store.register({
      email, name: null, passwordHash: "local-hash", role: "player", isMinor: false, emailVerified: new Date(),
    });
    f.verifyIdToken.mockResolvedValue({ ...await f.verifyIdToken(""), email: email.toUpperCase() });
    const { callback, headers } = await web(f);
    const response = await f.get(callback, headers);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${origin}/sign-in?error=ACCOUNT_LINK_REQUIRED`);
    expect(cookie(response, sessionCookieName)).toBeUndefined();
    expect(await f.store.getUserByAccount("google", sub)).toBeNull();
  });

  it("binds web linking to the original active cookie account and never replaces the session", async () => {
    const f = await fixture();
    const first = await f.existingAccount("first@example.test");
    const other = await f.existingAccount("other@example.test");
    await failure(await f.get("start?intent=link", first.browser), 400, "VALIDATION_ERROR");
    await failure(await f.get("start?intent=unknown"), 400, "VALIDATION_ERROR");
    await failure(await f.post("link/start", {}), 401, "UNAUTHENTICATED");
    await failure(await f.post("link/start", {}, first.bearer), 401, "UNAUTHENTICATED");
    await failure(await f.post("link/start", {}, { ...first.browser, origin: "https://foreign.test" }), 403, "CSRF_INVALID");
    await failure(await f.post("link/start", {}, { ...first.browser, "x-csrf-token": other.browser["x-csrf-token"] }), 403, "CSRF_INVALID");
    await failure(await f.post("link/start", { returnTo: "//foreign.test" }, first.browser), 400, "VALIDATION_ERROR");
    await failure(await f.post("link/start", { intent: "link" }, first.browser), 400, "VALIDATION_ERROR");
    const switched = await web(f, "", first.browser);
    const denied = await f.get(switched.callback, { cookie: `${switched.header.split(";")[0]}; ${other.browser.cookie}` });
    expect(cookie(denied, "__Host-courtside-google-oauth")).toContain("Max-Age=0");
    await failure(denied, 401, "UNAUTHENTICATED");
    expect(f.exchangeCode).not.toHaveBeenCalled();
    expect(await f.store.getUserByAccount("google", sub)).toBeNull();

    const flow = await web(f, "", first.browser);
    expect(flow.authorization.origin).toBe("https://accounts.google.com");
    expect(flow.authorization.searchParams.get("code_challenge_method")).toBe("S256");
    const linked = await f.get(flow.callback, flow.headers);
    expect(linked.status).toBe(302);
    expect(linked.headers.get("location")).toBe(`${origin}/settings/account?linked=google`);
    expect(linked.headers.getSetCookie()).toHaveLength(1);
    expect(await f.store.getUserByAccount("google", sub)).toMatchObject({ id: first.account.id });
    expect((await f.me(first.browser)).status).toBe(200);

    const repeat = await web(f, "/settings/security?linked=google", first.browser);
    const noOp = await f.get(repeat.callback, repeat.headers);
    expect(noOp.headers.get("location")).toBe(`${origin}/settings/security?linked=google`);
    expect(noOp.headers.getSetCookie()).toHaveLength(1);

    const conflict = await web(f, "", other.browser);
    const rejected = await f.get(conflict.callback, conflict.headers);
    expect(rejected.headers.get("location")).toBe(`${origin}/settings/account?error=GOOGLE_ALREADY_LINKED`);
    expect(rejected.headers.getSetCookie()).toHaveLength(1);
    expect(await f.store.getUserByAccount("google", sub)).toMatchObject({ id: first.account.id });
  });

  it("requires a fresh link nonce for the authenticated account and revokes Google-issued sessions on unlink", async () => {
    const f = await fixture();
    const first = await f.existingAccount("first@example.test");
    const other = await f.existingAccount("other@example.test");
    await failure(await f.post("mobile/start", { mode: "id_token", platform: "ios", intent: "link" }), 401, "UNAUTHENTICATED");
    await failure(await f.post("link", mobileInput), 401, "UNAUTHENTICATED");
    const signin = { ...mobileInput, ...await f.mobileTransaction("id_token") };
    await failure(await f.post("link", signin, first.bearer), 400, "GOOGLE_TOKEN_INVALID");

    const input = { ...mobileInput, ...await f.mobileTransaction("id_token", "ios", first.bearer) };
    await failure(await f.post("mobile", input, first.bearer), 400, "GOOGLE_TOKEN_INVALID");
    await failure(await f.post("link", input, other.bearer), 400, "GOOGLE_TOKEN_INVALID");
    const linked = await f.post("link", input, first.bearer);
    expect(linked.status).toBe(204);
    expect(await linked.text()).toBe("");
    expect(linked.headers.getSetCookie()).toEqual([]);
    expect(await f.store.getUserByAccount("google", sub)).toMatchObject({ id: first.account.id });
    await failure(await f.post("link", input, first.bearer), 400, "GOOGLE_TOKEN_INVALID");

    const retry = { ...mobileInput, ...await f.mobileTransaction("id_token", "ios", first.bearer) };
    expect((await f.post("link", retry, first.bearer)).status).toBe(204);
    const conflict = { ...mobileInput, ...await f.mobileTransaction("id_token", "ios", other.bearer) };
    await failure(await f.post("link", conflict, other.bearer), 409, "GOOGLE_ALREADY_LINKED");
    await failure(await f.post("link", conflict, other.bearer), 400, "GOOGLE_TOKEN_INVALID");
    expect(await f.store.getUserByAccount("google", sub)).toMatchObject({ id: first.account.id });

    const signinResponse = await f.mobile();
    expect(signinResponse.status).toBe(200);
    const { accessToken } = await signinResponse.json();
    const auth = { authorization: `Bearer ${accessToken}` };
    expect((await f.me(auth)).status).toBe(200);
    await f.store.unlinkAccount("google", sub);
    await failure(await f.me(auth), 401, "UNAUTHENTICATED");
    expect((await f.me(first.bearer)).status).toBe(200);
  });

  it("requires session-bound CSRF and a trusted Origin for cookie-based native linking", async () => {
    const f = await fixture();
    const { browser } = await f.existingAccount("first@example.test");
    const start = { mode: "id_token", platform: "ios", intent: "link" };
    await failure(await f.post("mobile/start", start, { ...browser, "x-csrf-token": "wrong" }), 403, "CSRF_INVALID");
    const input = { ...mobileInput, ...await f.mobileTransaction("id_token", "ios", browser) };
    await failure(await f.post("link", input, { ...browser, origin: "https://foreign.test" }), 403, "CSRF_INVALID");
    expect((await f.post("link", input, browser)).status).toBe(204);
  });

  it("cannot attach a Google subject if the authorizing session is revoked during verification", async () => {
    const f = await fixture();
    const { bearer, sessionToken } = await f.existingAccount("link@example.test");
    const input = { ...mobileInput, ...await f.mobileTransaction("id_token", "ios", bearer) };
    const claims = await f.verifyIdToken("");
    f.verifyIdToken.mockImplementationOnce(async () => {
      await f.store.deleteSession(sessionToken);
      return claims;
    });
    await failure(await f.post("link", input, bearer), 401, "UNAUTHENTICATED");
    expect(await f.store.getUserByAccount("google", sub)).toBeNull();
  });

  it("revokes only the replaced cookie session on Google reauthentication", async () => {
    const f = await fixture();
    const prior = await f.existingAccount(email);
    const otherToken = randomBytes(32).toString("base64url");
    const independent = { cookie: `${sessionCookieName}=${otherToken}` };
    await f.store.createSession({ userId: prior.account.id, sessionToken: otherToken, expires: new Date(Date.now() + 600_000) });
    await f.store.linkAccount({ provider: "google", providerAccountId: sub, userId: prior.account.id, type: "oauth" });
    const flow = await web(f);
    const response = await f.get(flow.callback, { cookie: `${flow.headers.cookie}; ${prior.browser.cookie}` });
    expect(response.status).toBe(302);
    const current = { cookie: cookie(response, sessionCookieName)!.split(";")[0] };
    expect((await f.me(current)).status).toBe(200);
    await failure(await f.me(prior.browser), 401, "UNAUTHENTICATED");
    expect((await f.me(independent)).status).toBe(200);
  });

  it.each([{ iss: "https://example.test" }, { aud: "other-client" }, { exp: 0 }, { sub: "" }, { nonce: "wrong" },
    { iat: undefined }, { iat: 0 }, { iat: 10_000_000_000 }])(
    "rejects invalid mobile token claims %j",
    async (override) => {
      const f = await fixture();
      const input = { ...mobileInput, ...await f.mobileTransaction("id_token") };
      f.verifyIdToken.mockResolvedValue({ ...await f.verifyIdToken(""), ...override });
      await failure(await f.post("mobile", input), 400, "GOOGLE_TOKEN_INVALID");
      expect(await f.store.getUserByEmail(email)).toBeNull();
    },
  );

  it("accepts mobile PKCE and rejects foreign origins, mixed inputs, missing ID-token nonce and malformed URIs", async () => {
    const f = await fixture();
    const exchange = { code: "provider-code", codeVerifier: verifier, redirectUri, platform: "ios" };
    const input = { ...exchange, ...await f.mobileTransaction("pkce") };
    await failure(await f.post("mobile", input, { origin: "https://evil.test" }), 400, "VALIDATION_ERROR");
    await failure(await f.post("mobile", { ...input, idToken: "other" }), 400, "VALIDATION_ERROR");
    await failure(await f.post("mobile", { ...input, redirectUri: "/callback" }), 400, "VALIDATION_ERROR");
    await failure(await f.post("mobile", { ...input, redirectUri: `${redirectUri}/` }), 400, "VALIDATION_ERROR");
    await failure(await f.post("mobile", { ...input, redirectUri: ` ${redirectUri}` }), 400, "VALIDATION_ERROR");
    await failure(await f.post("mobile", { ...input, redirectUri: nativeRedirectUri }), 400, "VALIDATION_ERROR");
    await failure(await f.post("mobile", { ...input, nonce: undefined }), 400, "VALIDATION_ERROR");
    await failure(await f.post("mobile", { ...input, platform: undefined }), 400, "VALIDATION_ERROR");
    await failure(await f.post("mobile", { ...mobileInput, nonce: undefined }), 400, "VALIDATION_ERROR");
    await failure(await f.post("mobile", { ...mobileInput, nonce: input.nonce, idToken: "x".repeat(4097) }), 400, "VALIDATION_ERROR");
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

  it("exchanges iOS PKCE codes only for the configured iOS audience", async () => {
    const f = await fixture();
    const exchange = { code: "provider-code", codeVerifier: verifier, redirectUri, platform: "ios" };
    const input = { ...exchange, ...await f.mobileTransaction("pkce", "ios") };
    const claims = await f.verifyIdToken("");
    f.verifyIdToken.mockResolvedValueOnce({ ...claims, aud: webConfig.clientId });
    await failure(await f.post("mobile", input), 400, "GOOGLE_TOKEN_INVALID");
    await failure(await f.post("mobile", input), 400, "GOOGLE_TOKEN_INVALID");
    expect(f.exchangeCode).toHaveBeenCalledTimes(1);
    expect((await f.post("mobile", { ...input, code: "fresh-provider-code" })).status).toBe(202);
    expect(f.exchangeCode).toHaveBeenLastCalledWith({ ...exchange, code: "fresh-provider-code" });
  });

  it("accepts Android Credential Manager only with a web-audience ID token and no redirect", async () => {
    const f = await fixture();
    await failure(await f.post("mobile/start", { platform: "android", mode: "pkce" }), 400, "VALIDATION_ERROR");
    await failure(await f.post("mobile", { mode: "pkce", platform: "android", nonce: "nonce",
      code: "provider-code", codeVerifier: verifier, redirectUri }), 400, "VALIDATION_ERROR");
    const input = { ...mobileInput, ...await f.mobileTransaction("id_token", "android") };
    await failure(await f.post("mobile", { ...input, redirectUri }), 400, "VALIDATION_ERROR");
    f.verifyIdToken.mockResolvedValueOnce({ ...await f.verifyIdToken(""), aud: mobileConfig.ios.clientId });
    await failure(await f.post("mobile", input), 400, "GOOGLE_TOKEN_INVALID");
    expect((await f.post("mobile", input)).status).toBe(202);
    expect(f.exchangeCode).not.toHaveBeenCalled();
  });

  it("rejects unknown, expired and mismatched mobile transactions before contacting Google", async () => {
    const f = await fixture();
    await failure(await f.post("mobile/start", { platform: "web", mode: "id_token" }), 400, "VALIDATION_ERROR");
    const input = { ...mobileInput, ...await f.mobileTransaction("id_token") };
    await failure(await f.post("mobile", { ...input, nonce: "unknown" }), 400, "GOOGLE_TOKEN_INVALID");
    await failure(await f.post("mobile", { ...input, platform: "android" }), 400, "GOOGLE_TOKEN_INVALID");
    await failure(await f.post("mobile", { mode: "pkce", platform: input.platform, nonce: input.nonce,
      code: "provider-code", codeVerifier: verifier, redirectUri }), 400, "GOOGLE_TOKEN_INVALID");
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 600_000);
    try {
      await failure(await f.post("mobile", input), 400, "GOOGLE_TOKEN_INVALID");
    } finally {
      clock.mockRestore();
    }
    expect(f.verifyIdToken).not.toHaveBeenCalled();
    expect(f.exchangeCode).not.toHaveBeenCalled();
  });

  it("consumes mobile transactions only once and rejects a repeated token ID", async () => {
    const f = await fixture();
    const transaction = await f.mobileTransaction("id_token");
    f.verifyIdToken.mockResolvedValue({ ...await f.verifyIdToken(""), jti: "repeated-id" });
    const input = { ...mobileInput, ...transaction };
    const responses = await Promise.all([f.post("mobile", input), f.post("mobile", input)]);
    expect(responses.map((response) => response.status).sort()).toEqual([202, 400]);
    await failure(responses.find((response) => response.status === 400)!, 400, "GOOGLE_TOKEN_INVALID");
    const fresh = await f.mobileTransaction("id_token");
    f.verifyIdToken.mockResolvedValue({ ...await f.verifyIdToken(""), jti: "repeated-id" });
    await failure(await f.post("mobile", { ...mobileInput, ...fresh }), 400, "GOOGLE_TOKEN_INVALID");
  });

  it("distinguishes a PKCE rejection from a transient Google outage", async () => {
    const f = await fixture();
    const transaction = await f.mobileTransaction("pkce");
    const input = { ...transaction, code: "rejected-code", codeVerifier: verifier, redirectUri };
    f.exchangeCode.mockRejectedValueOnce(new ApiError("OAUTH_CODE_EXCHANGE_FAILED"));
    await failure(await f.post("mobile", input), 400, "OAUTH_CODE_EXCHANGE_FAILED");
    f.verifyIdToken.mockRejectedValueOnce(new ApiError("GOOGLE_OAUTH_UNAVAILABLE"));
    await failure(await f.post("mobile", { ...input, code: "second-code" }), 503, "GOOGLE_OAUTH_UNAVAILABLE");
  });

  it("rate-limits the Google routes independently and still clears state on a limited callback", async () => {
    const f = await fixture(true, { perIp: 1 });
    const { callback, headers } = await web(f);
    await failure(await f.get("start"), 429, "RATE_LIMITED");
    expect((await f.get(callback, headers)).status).toBe(302);
    const limited = await f.get(callback, headers);
    expect(cookie(limited, "__Host-courtside-google-oauth")).toContain("Max-Age=0");
    await failure(limited, 429, "RATE_LIMITED");
    expect((await f.mobile()).status).toBe(202);
    await failure(await f.post("mobile/start", { platform: "ios", mode: "id_token" }), 429, "RATE_LIMITED");
    await failure(await f.post("mobile", mobileInput), 429, "RATE_LIMITED");
    await failure(await f.post("complete", {}), 400, "VALIDATION_ERROR");
    await failure(await f.post("complete", {}), 429, "RATE_LIMITED");
  });

  it("consumes valid state on a 429, and bounds an unauthenticated callback's work", async () => {
    const f = await fixture(true, { perIp: 1 });
    const { callback, headers } = await web(f);
    const consume = vi.spyOn(f.store, "consumeGoogleState");
    await failure(await f.get(`callback?state=${"a".repeat(257)}`, headers), 400, "OAUTH_STATE_INVALID");
    expect(consume).not.toHaveBeenCalled();
    const limited = await f.get(callback, headers);
    expect(cookie(limited, "__Host-courtside-google-oauth")).toContain("Max-Age=0");
    await failure(limited, 429, "RATE_LIMITED");
    expect(consume).toHaveBeenCalledTimes(1);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    try {
      await failure(await f.get(callback, headers), 400, "OAUTH_STATE_INVALID");
    } finally {
      clock.mockRestore();
    }
    expect(f.exchangeCode).not.toHaveBeenCalled();
  });

  it("consumes valid state on an unconfigured callback and rate-limits unavailable routes", async () => {
    const f = await fixture(true, { perIp: 2 });
    const { callback, headers } = await web(f);
    const config = f.oauthConfig.web;
    f.oauthConfig.web = undefined;
    const unavailable = await f.get(callback, headers);
    expect(cookie(unavailable, "__Host-courtside-google-oauth")).toContain("Max-Age=0");
    await failure(unavailable, 503, "GOOGLE_OAUTH_NOT_CONFIGURED");
    await failure(await f.get("start"), 503, "GOOGLE_OAUTH_NOT_CONFIGURED");
    await failure(await f.get("start"), 429, "RATE_LIMITED");
    f.oauthConfig.web = config;
    await failure(await f.get(callback, headers), 400, "OAUTH_STATE_INVALID");
    expect(f.exchangeCode).not.toHaveBeenCalled();
  });

  it.each([["player", 22, false], ["player", 16, true], ["coach", 22, false]] as const)(
    "creates a passwordless %s aged %i only after completing onboarding", async (role, age, isMinor) => {
      const { post, store, me, visibility, mobile } = await fixture();
      const responseFromMobile = await mobile();
      expect(responseFromMobile.status).toBe(202);
      const { pendingToken } = await responseFromMobile.json();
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
      expect(await store.getUserByEmail(email)).toMatchObject({ termsVersion: complete.termsVersion, acceptedTermsAt: expect.any(Date) });
      expect(body.session.account).not.toHaveProperty("dateOfBirth");
      expect(body.session.account).not.toHaveProperty("acceptedTermsAt");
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
    const { post, store, csrf, mobile } = await fixture();
    const { pendingToken } = await (await mobile()).json();
    const bearer = { ...complete, transport: "bearer", pendingToken };
    await failure(await post("complete", { ...bearer, acceptedTerms: undefined }), 400, "VALIDATION_ERROR");
    await failure(await post("complete", { ...bearer, acceptedTerms: false }), 400, "VALIDATION_ERROR");
    await failure(await post("complete", { ...bearer, termsVersion: undefined }), 400, "VALIDATION_ERROR");
    await failure(await post("complete", { ...bearer, termsVersion: "old-version" }), 400, "VALIDATION_ERROR");
    await failure(await post("complete", { ...bearer, termsVersion: "v".repeat(65) }), 400, "VALIDATION_ERROR");
    await failure(await post("complete", { ...bearer, name: "a".repeat(121) }), 400, "VALIDATION_ERROR");
    await failure(await post("complete", { ...bearer, pendingToken: "x".repeat(2049) }), 400, "VALIDATION_ERROR");
    await failure(await post("complete", { ...bearer, dateOfBirth: `${currentYear - 10}-01-01` }), 403, "AGE_INELIGIBLE");
    await failure(await post("complete", { ...bearer, dateOfBirth: `${currentYear - 10}-01-01` }), 400, "PENDING_TOKEN_INVALID");
    await failure(await post("complete", bearer), 400, "PENDING_TOKEN_INVALID");
    const second = await (await mobile()).json();
    await failure(await post("complete", { ...bearer, pendingToken: second.pendingToken,
      role: "coach", dateOfBirth: `${currentYear - 16}-01-01` }), 403, "ROLE_INELIGIBLE");
    await failure(await post("complete", { ...bearer, pendingToken: second.pendingToken }), 400, "PENDING_TOKEN_INVALID");
    await failure(await post("complete", { ...bearer, pendingToken: "invalid" }), 400, "PENDING_TOKEN_INVALID");
    const headers = await csrf();
    await failure(await post("complete", { ...complete, transport: "cookie" }, {
      ...headers, cookie: `${headers.cookie}; __Host-courtside-google-pending=${pendingToken}`,
    }), 400, "PENDING_TOKEN_INVALID");
    expect(await store.getUserByEmail(email)).toBeNull();
  });

  it("rejects tampered, revoked and expired pending tokens without creating an account", async () => {
    const { post, store, mobile } = await fixture();
    const { pendingToken, expiresAt } = await (await mobile()).json();
    const input = { ...complete, transport: "bearer", pendingToken };
    expect(Buffer.from(pendingToken, "base64url").includes(email)).toBe(false);
    await failure(await post("complete", { ...input,
      pendingToken: (pendingToken[0] === "A" ? "B" : "A") + pendingToken.slice(1),
    }), 400, "PENDING_TOKEN_INVALID");
    const second = await (await mobile()).json();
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

  it("does not create an account without a configured active Terms/Privacy version", async () => {
    const { post, store, mobile } = await fixture(true, { termsVersion: "" });
    const { pendingToken } = await (await mobile()).json();
    await failure(await post("complete", { ...complete, transport: "bearer", pendingToken }), 400, "VALIDATION_ERROR");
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

  it("clears and revokes the pending cookie on terminal age denial", async () => {
    const f = await fixture();
    const { callback, headers } = await web(f);
    const pending = cookie(await f.get(callback, headers), "__Host-courtside-google-pending")!.split(";")[0];
    const csrf = await f.csrf();
    const browser = { ...csrf, cookie: `${pending}; ${csrf.cookie}` };
    const input = { ...complete, transport: "cookie" };
    const denied = await f.post("complete", { ...input, dateOfBirth: `${currentYear - 10}-01-01` }, browser);
    expect(cookie(denied, "__Host-courtside-google-pending")).toContain("Max-Age=0");
    await failure(denied, 403, "AGE_INELIGIBLE");
    await failure(await f.post("complete", input, browser), 400, "PENDING_TOKEN_INVALID");
    expect(await f.store.getUserByEmail(email)).toBeNull();
  });
});
