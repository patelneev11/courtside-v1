import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApiServer } from "../../src/app.js";
import * as passwords from "../../src/auth/password.js";
import { createClient } from "../../src/client/generated.js";
import { MemoryAuthStore } from "../../src/db/memory-store.js";

let store: MemoryAuthStore;
let server: Server;
let baseUrl: string;
const origin = "https://api.example.test";
const authSecret = randomBytes(32).toString("base64url");
const sameOrigin = { origin, "sec-fetch-site": "same-origin" };
const dob = (age: number) => `${new Date().getUTCFullYear() - age}-01-01`;
const player = {
  email: "player@example.test", password: "a-long-passphrase", name: "Player", role: "player", dateOfBirth: dob(25),
} as const;
const coach = { ...player, email: "coach@example.test", name: "Coach", role: "coach" } as const;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const post = (path: string, body: unknown, headers?: Record<string, string>) => fetch(`${baseUrl}${path}`, {
  method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
});
const browserCookie = (response: Response) => response.headers.get("set-cookie")!.split(";")[0];

async function loginCsrfHeaders() {
  const response = await fetch(`${baseUrl}/auth/csrf`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("set-cookie")).toMatch(
    /^__Host-courtside-login-csrf=.+; Path=\/; HttpOnly; SameSite=Strict; Secure; Max-Age=\d+$/,
  );
  const { csrfToken } = await response.json();
  expect(csrfToken).toEqual(expect.any(String));
  return { origin, cookie: browserCookie(response), "x-csrf-token": csrfToken as string };
}

async function start(rateLimit?: { perIp: number; perEmail: number; windowMs: number }, trustProxy?: boolean) {
  store = new MemoryAuthStore();
  server = createApiServer({ store, origin, authSecret, rateLimit, trustProxy });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
}
beforeEach(() => start());

async function stop() {
  if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
}
afterEach(async () => {
  vi.restoreAllMocks();
  await stop();
});

async function error(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({
    error: { code, details: {}, message: expect.any(String), requestId: expect.any(String) },
  });
}

async function login(
  email: string = player.email, password: string = player.password, transport: "cookie" | "bearer" = "bearer",
  headers?: Record<string, string>,
) {
  return post("/auth/login", { email, password, transport }, headers);
}

describe("standalone API", () => {
  it("serves health only when the store is ready", async () => {
    expect(await (await fetch(`${baseUrl}/health`)).json()).toEqual({ status: "ok" });
    vi.spyOn(store, "healthCheck").mockRejectedValueOnce(new Error("Store unavailable"));
    await error(await fetch(`${baseUrl}/health`), 503, "SERVICE_UNAVAILABLE");
  });

  it.each([player, coach])("signs up a $role and grants only their role without starting a session", async (input) => {
    const sessionWrites = vi.spyOn(store, "createSession");
    const response = await post("/auth/signup", input);
    expect(response.status).toBe(201);
    expect(response.headers.get("set-cookie")).toBeNull();
    const body = await response.json();
    expect(body).toEqual({
      id: expect.any(String), email: input.email, name: input.name, roles: [input.role], image: null,
      emailVerified: null, isMinor: false, createdAt: expect.any(String), updatedAt: expect.any(String),
    });
    expect(sessionWrites).not.toHaveBeenCalled();
    await error(await post("/auth/signup", { ...input, email: input.email.toUpperCase() }), 409, "EMAIL_IN_USE");
  });

  it("accepts an equals sign in the email local part and allows omission of name at signup", async () => {
    const email = "alex=tennis@example.com";
    const response = await post("/auth/signup", { ...player, email, name: undefined });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ email, name: null });
  });

  it("rejects invalid and admin signup input", async () => {
    await error(await post("/auth/signup", { ...player, role: "admin" }), 400, "VALIDATION_ERROR");
    await error(await post("/auth/signup", { email: "", password: "", role: "player" }), 400, "VALIDATION_ERROR");
    await error(await post("/auth/signup", { ...player, password: "too-short" }), 400, "VALIDATION_ERROR");
    await error(await post("/auth/signup", { ...player, name: "A\u0000B" }), 400, "VALIDATION_ERROR");
  });

  it("returns stable errors and logs unexpected failures with the response request ID", async () => {
    const malformed = fetch(`${baseUrl}/auth/signup`, {
      method: "POST", body: "{", headers: { "content-type": "application/json" },
    });
    await error(await malformed, 400, "VALIDATION_ERROR");
    await error(await post("/auth/signup", player, { origin: "https://other.example.test" }), 403, "FORBIDDEN");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(store, "getUserByEmail").mockRejectedValueOnce(new Error("Store unavailable"));
    const response = await login();
    const { error: { requestId } } = await response.clone().json();
    await error(response, 500, "INTERNAL_ERROR");
    expect(log).toHaveBeenCalledWith(expect.any(String), {
      method: "POST", path: "/api/v1/auth/login", requestId, message: "Store unavailable",
    });
    await error(await fetch(`${baseUrl}/missing`), 404, "NOT_FOUND");
  });

  it("logs in with a database session and refuses unknown users and bad passwords", async () => {
    await post("/auth/signup", player);
    const response = await login();
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.json()).toMatchObject({
      transport: "bearer", session: {
        account: { email: player.email, roles: ["player"] }, expiresAt: expect.any(String), csrfToken: null,
      },
      accessToken: expect.any(String),
    });
    await error(await login(player.email, "wrong"), 401, "INVALID_CREDENTIALS");
    await error(await login(coach.email), 401, "INVALID_CREDENTIALS");
  });

  it("reads and revokes bearer sessions without cookies and rejects missing, invalid or expired sessions", async () => {
    await post("/auth/signup", player);
    const { accessToken } = await (await login()).json();
    const headers = bearer(accessToken);
    const session = (headers?: HeadersInit) => fetch(`${baseUrl}/auth/session`, { headers });
    expect(await (await session(headers)).json()).toMatchObject({
      account: { email: player.email, roles: ["player"] }, expiresAt: expect.any(String), csrfToken: null,
    });
    await error(await session(), 401, "UNAUTHENTICATED");
    await error(await session(bearer("invalid")), 401, "UNAUTHENTICATED");
    const expired = await login();
    const second = (await expired.json()).accessToken;
    await store.updateSession({ sessionToken: second, expires: new Date(0) });
    await error(await session(bearer(second)), 401, "UNAUTHENTICATED");
    const logout = await fetch(`${baseUrl}/auth/logout`, {
      method: "POST", headers: { ...headers, cookie: "__Secure-authjs.session-token=stray" },
    });
    expect(logout.status).toBe(204);
    expect(logout.headers.get("set-cookie")).toBeNull();
    await error(await session(headers), 401, "UNAUTHENTICATED");
  });

  it("returns only the authenticated account from /me and does not expose uncontracted routes", async () => {
    await post("/auth/signup", player);
    const { accessToken } = await (await login()).json();
    const headers = bearer(accessToken);
    const me = (headers?: HeadersInit) => fetch(`${baseUrl}/me`, { headers });
    await error(await me(), 401, "UNAUTHENTICATED");
    expect(await (await me(headers)).json()).toMatchObject({ email: player.email, roles: ["player"] });
    for (const path of ["/roles/player", "/roles/coach", "/roles/admin", "/auth/providers"]) {
      await error(await fetch(`${baseUrl}${path}`, { headers }), 404, "NOT_FOUND");
    }
    for (const path of ["/auth/signin", "/auth/signout"]) {
      await error(await post(path, {}), 404, "NOT_FOUND");
    }
  });

  it("sets a Secure HttpOnly cookie on web login without exposing its token", async () => {
    const signup = await post("/auth/signup", player, sameOrigin);
    expect(signup.status).toBe(201);
    expect(signup.headers.get("set-cookie")).toBeNull();
    const response = await login(player.email, player.password, "cookie", await loginCsrfHeaders());
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toMatch(
      /^__Secure-authjs.session-token=.+; Path=\/api\/v1; HttpOnly; SameSite=Lax; Secure;/,
    );
    expect(response.headers.getSetCookie()).toContain(
      "__Host-courtside-login-csrf=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0",
    );
    const result = await response.json();
    expect(result).toEqual({
      transport: "cookie", session: {
        account: expect.objectContaining({ email: player.email }), expiresAt: expect.any(String), csrfToken: expect.any(String),
      },
    });
    const cookie = browserCookie(response);
    expect(result.session.csrfToken).not.toBe(cookie.split("=")[1]);
    expect(await (await fetch(`${baseUrl}/auth/session`, { headers: { cookie } })).json()).toEqual(result.session);
  });

  it("requires an allowed Origin and a matching CSRF token on cookie login and logout", async () => {
    const bootstrap = await loginCsrfHeaders();
    const other = await loginCsrfHeaders();
    const signIn = (headers?: Record<string, string>) => login(player.email, player.password, "cookie", headers);
    await error(await signIn(), 403, "CSRF_INVALID");
    await error(await signIn(sameOrigin), 403, "CSRF_INVALID");
    await error(await signIn({ origin, "x-csrf-token": bootstrap["x-csrf-token"] }), 403, "CSRF_INVALID");
    await error(await signIn({ ...bootstrap, cookie: other.cookie }), 403, "CSRF_INVALID");
    await error(await signIn({ ...bootstrap, origin: "https://other.example.test" }), 403, "CSRF_INVALID");
    await error(await fetch(`${baseUrl}/auth/csrf`, { headers: { origin: "https://other.example.test" } }), 403, "CSRF_INVALID");
    await post("/auth/signup", player);
    const signedIn = await signIn(bootstrap);
    expect(signedIn.status).toBe(200);
    const cookie = browserCookie(signedIn);
    const { session: { csrfToken } } = await signedIn.json();
    expect((await fetch(`${baseUrl}/auth/session`, { headers: { cookie } })).status).toBe(200);
    const logout = (headers?: Record<string, string>) => fetch(`${baseUrl}/auth/logout`, {
      method: "POST", headers: { cookie, ...headers },
    });
    await error(await post("/auth/signup", { ...coach }, { cookie }), 403, "CSRF_INVALID");
    expect((await post("/auth/signup", coach, { cookie, origin })).status).toBe(201);
    await error(await logout(), 403, "CSRF_INVALID");
    await error(await logout(bearer("invalid")), 401, "UNAUTHENTICATED");
    await error(await logout({ "x-csrf-token": csrfToken }), 403, "CSRF_INVALID");
    await error(await logout({ origin: "https://other.example.test", "x-csrf-token": csrfToken }), 403, "CSRF_INVALID");
    await error(await logout({ origin, "x-csrf-token": bootstrap["x-csrf-token"] }), 403, "CSRF_INVALID");
    const newer = await signIn(await loginCsrfHeaders());
    const newerCookie = browserCookie(newer);
    const newerCsrf = (await newer.json()).session.csrfToken;
    expect(newerCookie).not.toBe(cookie);
    await error(await logout({ origin, "x-csrf-token": newerCsrf }), 403, "CSRF_INVALID");
    const response = await logout({ origin, "x-csrf-token": csrfToken });
    expect(response.status).toBe(204);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    await error(await fetch(`${baseUrl}/auth/session`, { headers: { cookie } }), 401, "UNAUTHENTICATED");
  });

  it("rejects a fabricated matching login CSRF cookie and header before checking credentials", async () => {
    const forged = "a".repeat(43);
    const verify = vi.spyOn(passwords, "verifyPassword");
    await error(await login(player.email, player.password, "cookie", {
      origin, cookie: `__Host-courtside-login-csrf=${forged}`, "x-csrf-token": forged,
    }), 403, "CSRF_INVALID");
    expect(verify).not.toHaveBeenCalled();
  });

  it("rejects an expired authentic login CSRF cookie before checking credentials", async () => {
    const bootstrap = await loginCsrfHeaders();
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5 * 60_000);
    const verify = vi.spyOn(passwords, "verifyPassword");
    try {
      await error(await login(player.email, player.password, "cookie", bootstrap), 403, "CSRF_INVALID");
      expect(verify).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it("validates DOB and blocks ineligible signups without trusting a client consent flag", async () => {
    for (const dateOfBirth of [undefined, "2013-02-30", "2999-01-01"]) {
      await error(await post("/auth/signup", { ...player, dateOfBirth }), 400, "VALIDATION_ERROR");
    }
    await error(await post("/auth/signup", { ...player, dateOfBirth: dob(12) }), 403, "AGE_INELIGIBLE");
    await error(await post("/auth/signup", { ...player, dateOfBirth: dob(12), parentalConsentVerified: true }),
      400, "VALIDATION_ERROR");
    await error(await post("/auth/signup", { ...coach, dateOfBirth: dob(17) }), 403, "ROLE_INELIGIBLE");
    await error(await post("/auth/signup", { ...player, dateOfBirth: dob(13), isMinor: false }), 400, "VALIDATION_ERROR");
    expect(await store.getUserByEmail(coach.email)).toBeNull();
    const signup = await post("/auth/signup", { ...player, dateOfBirth: dob(13) });
    expect(signup.status).toBe(201);
    const body = await signup.json();
    expect(body).not.toHaveProperty("dateOfBirth");
    expect(body).toMatchObject({ isMinor: true });
    expect(await store.getUserByEmail(player.email)).toMatchObject({ isMinor: true });
    expect((await post("/auth/signup", { ...coach, dateOfBirth: dob(18) })).status).toBe(201);
    expect(await store.getUserByEmail(coach.email)).toMatchObject({ isMinor: false });
  });

  it.each([
    { perIp: 1, perEmail: 5, email: "another@example.test" },
    { perIp: 5, perEmail: 1, email: " PLAYER@EXAMPLE.TEST " },
  ])("limits $email before hashing or verifying, across signup and login", async ({ perIp, perEmail, email }) => {
    await stop();
    await start({ perIp, perEmail, windowMs: 60_000 });
    const hash = vi.spyOn(passwords, "hashPassword");
    const verify = vi.spyOn(passwords, "verifyPassword");
    expect((await post("/auth/signup", player)).status).toBe(201);
    const rejected = await login(email);
    expect(Number(rejected.headers.get("retry-after"))).toBeGreaterThan(0);
    await error(rejected, 429, "RATE_LIMITED");
    await error(await post("/auth/signup", { ...player, email }), 429, "RATE_LIMITED");
    expect(hash).toHaveBeenCalledTimes(1);
    expect(verify).not.toHaveBeenCalled();
  });

  it("uses the generated client for signup, bearer login, session and logout", async () => {
    const client = createClient(baseUrl);
    expect((await client.signUp(player)).roles).toEqual(["player"]);
    const result = await client.logIn({ email: player.email, password: player.password, transport: "bearer" });
    expect(result.transport).toBe("bearer");
    if (result.transport !== "bearer") throw new Error("Missing bearer login");
    const token = result.accessToken;
    expect((await client.getSession({ token })).account.email).toBe(player.email);
    expect((await client.getMe({ token })).roles).toEqual(["player"]);
    await client.logOut({ token });
    await expect(client.getSession({ token })).rejects.toMatchObject({ status: 401, code: "UNAUTHENTICATED" });
  });

  it("uses the generated client to bootstrap and send CSRF headers for cookie login and logout", async () => {
    let cookie: string | undefined;
    const fetcher: typeof fetch = async (input, init) => {
      expect(init?.credentials).toBe("same-origin");
      const headers = new Headers(init?.headers);
      if (init?.method === "POST") headers.set("Origin", origin);
      if (cookie) headers.set("Cookie", cookie);
      const response = await fetch(input, { ...init, headers });
      if (response.headers.has("Set-Cookie")) cookie = browserCookie(response);
      return response;
    };
    const client = createClient(baseUrl, fetcher);
    await client.signUp(player);
    const { csrfToken } = await client.getLoginCsrfToken();
    const result = await client.logIn({ email: player.email, password: player.password, transport: "cookie" }, { csrfToken });
    if (result.transport !== "cookie") throw new Error("Missing cookie login");
    const sessionToken: string = result.session.csrfToken;
    await client.logOut({ csrfToken: sessionToken });
    await expect(client.getSession()).rejects.toMatchObject({ status: 401, code: "UNAUTHENTICATED" });
  });

  it("rate-limits CSRF bootstrap by IP without consuming the login attempt budget", async () => {
    await stop();
    await start({ perIp: 1, perEmail: 5, windowMs: 60_000 });
    await loginCsrfHeaders();
    const rejected = await fetch(`${baseUrl}/auth/csrf`);
    expect(Number(rejected.headers.get("retry-after"))).toBeGreaterThan(0);
    await error(rejected, 429, "RATE_LIMITED");
    expect((await post("/auth/signup", player)).status).toBe(201);
  });

  it.each([true, false, undefined])("selects the IP rate-limit bucket with trustProxy=%s", async (trustProxy) => {
    await stop();
    await start({ perIp: 1, perEmail: 5, windowMs: 60_000 }, trustProxy);
    const signup = (id: number, forwardedFor?: string) => post("/auth/signup", { ...player, email: `p${id}@example.test` },
      forwardedFor === undefined ? undefined : { "x-forwarded-for": forwardedFor });
    expect((await signup(1, "192.0.2.1")).status).toBe(201);
    const otherIp = await signup(2, "192.0.2.2");
    if (!trustProxy) {
      await error(otherIp, 429, "RATE_LIMITED");
      return;
    }
    expect(otherIp.status).toBe(201);
    await error(await signup(3, "192.0.2.3, 192.0.2.1"), 429, "RATE_LIMITED");
    expect((await signup(4)).status).toBe(201);
    await error(await signup(5, "192.0.2.4, not-an-ip"), 429, "RATE_LIMITED");
  });
});
