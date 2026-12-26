import { once } from "node:events";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApiServer } from "../../src/app.js";
import { createClient } from "../../src/client/generated.js";
import { MemoryAuthStore } from "../../src/db/memory-store.js";

let store: MemoryAuthStore;
let server: Server;
let baseUrl: string;
const player = { email: "player@example.test", password: "a-long-passphrase", name: "Player", role: "player" } as const;
const coach = { ...player, email: "coach@example.test", name: "Coach", role: "coach" } as const;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const post = (path: string, body: unknown) => fetch(`${baseUrl}${path}`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

beforeEach(async () => {
  store = new MemoryAuthStore();
  server = createApiServer({ store, origin: "https://api.example.test", secret: "test-only-not-a-real-secret" });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
});

afterEach(async () => {
  if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function error(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: { code } });
}

describe("standalone API", () => {
  it("serves health and the OpenAPI document", async () => {
    expect(await (await fetch(`${baseUrl}/health`)).json()).toEqual({ status: "ok" });
    const response = await fetch(`${baseUrl}/openapi.json`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ openapi: "3.1.0", paths: { "/auth/signup": { post: {} } } });
  });

  it.each([player, coach])("signs up a $role and atomically creates a role, profile, and session", async (input) => {
    const response = await post("/auth/signup", input);
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body).toMatchObject({ user: { email: input.email, name: input.name }, roles: [input.role] });
    expect(body.user).not.toHaveProperty("passwordHash");
    expect(store.profiles.get(body.user.id)).toEqual({ role: input.role, displayName: input.name });
    expect(await store.getSessionAndUser(body.sessionToken)).toMatchObject({
      user: { id: body.user.id }, session: { userId: body.user.id },
    });
    await error(await post("/auth/signup", { ...input, email: input.email.toUpperCase() }), 409, "EMAIL_ALREADY_EXISTS");
  });

  it("accepts an equals sign in the email local part at signup", async () => {
    const email = "alex=tennis@example.com";
    const response = await post("/auth/signup", { ...player, email });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ user: { email } });
  });

  it("rejects invalid and admin signup input", async () => {
    await error(await post("/auth/signup", { ...player, role: "admin" }), 400, "VALIDATION_ERROR");
    await error(await post("/auth/signup", { email: "", password: "", role: "player" }), 400, "VALIDATION_ERROR");
  });

  it("returns stable errors for malformed requests, cross-origin POSTs and store failures", async () => {
    const send = (body: string, origin?: string) => fetch(`${baseUrl}/auth/signup`, {
      method: "POST", body, headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
    });
    await error(await send("{"), 400, "VALIDATION_ERROR");
    await error(await send(JSON.stringify(player), "https://other.example.test"), 403, "FORBIDDEN");
    vi.spyOn(store, "getUserByEmail").mockRejectedValueOnce(new Error("Store unavailable"));
    await error(await post("/auth/signin", player), 500, "INTERNAL_ERROR");
    await error(await fetch(`${baseUrl}/missing`), 404, "NOT_FOUND");
  });

  it("signs in with a database session and refuses unknown users and bad passwords", async () => {
    await post("/auth/signup", player);
    const response = await post("/auth/signin", player);
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toMatch(/^authjs.session-token=.+; Path=\/api\/v1; HttpOnly; SameSite=Lax; Secure;/);
    expect(await response.json()).toMatchObject({
      user: { email: player.email }, roles: ["player"], session: { expires: expect.any(String) },
      sessionToken: expect.any(String),
    });
    await error(await post("/auth/signin", { ...player, password: "wrong" }), 401, "INVALID_CREDENTIALS");
    await error(await post("/auth/signin", coach), 401, "INVALID_CREDENTIALS");
  });

  it("accepts bearer tokens and cookies, rejects missing/invalid/expired sessions, and signs out", async () => {
    const signup = await post("/auth/signup", player);
    const { sessionToken } = await signup.json();
    const headers = bearer(sessionToken);
    const session = (headers?: HeadersInit) => fetch(`${baseUrl}/auth/session`, { headers });
    expect((await session(headers)).status).toBe(200);
    expect((await session({ cookie: `authjs.session-token=${sessionToken}` })).status).toBe(200);
    await error(await session(), 401, "UNAUTHORIZED");
    await error(await session(bearer("invalid")), 401, "UNAUTHORIZED");
    const expired = await post("/auth/signin", player);
    const second = (await expired.json()).sessionToken;
    await store.updateSession({ sessionToken: second, expires: new Date(0) });
    await error(await session(bearer(second)), 401, "UNAUTHORIZED");
    const signout = await fetch(`${baseUrl}/auth/signout`, { method: "POST", headers });
    expect(signout.status).toBe(204);
    expect(signout.headers.get("set-cookie")).toContain("Max-Age=0");
    await error(await session(headers), 401, "UNAUTHORIZED");
  });

  it("enforces roles and lets admins pass each role check", async () => {
    const playerData = await (await post("/auth/signup", player)).json();
    const coachData = await (await post("/auth/signup", coach)).json();
    store.roles.set(coachData.user.id, ["admin"]);
    const me = (headers?: HeadersInit) => fetch(`${baseUrl}/me`, { headers });
    await error(await me(), 401, "UNAUTHORIZED");
    const headers = bearer(playerData.sessionToken);
    expect(await (await me(headers)).json()).toMatchObject({ user: { email: player.email }, roles: ["player"] });
    for (const role of ["player", "coach", "admin"]) {
      const check = (headers?: HeadersInit) => fetch(`${baseUrl}/roles/${role}`, { headers });
      await error(await check(), 401, "UNAUTHORIZED");
      expect((await check(bearer(coachData.sessionToken))).status).toBe(200);
      if (role === "player") expect((await check(headers)).status).toBe(200);
      else await error(await check(headers), 403, "FORBIDDEN");
    }
  });

  it("exposes an Auth.js route", async () => {
    const response = await fetch(`${baseUrl}/auth/csrf`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ csrfToken: expect.any(String) });
    expect(await (await fetch(`${baseUrl}/auth/providers`)).json()).toEqual({});
  });

  it("uses the generated client for signup, signin, session and roles", async () => {
    const client = createClient(baseUrl);
    expect((await client.signUp(player)).roles).toEqual(["player"]);
    const { sessionToken } = await client.signIn(player);
    expect((await client.getSession({ token: sessionToken })).user.email).toBe(player.email);
    expect((await client.checkPlayerRole({ token: sessionToken })).allowed).toBe(true);
    await expect(client.checkCoachRole({ token: sessionToken })).rejects.toMatchObject({
      status: 403, code: "FORBIDDEN",
    });
  });
});
