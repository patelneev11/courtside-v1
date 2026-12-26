import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { Pool } from "pg";
import { afterAll, expect, it, describe } from "vitest";
import { createApiServer } from "../../src/app.js";
import { createCourtsideAuthAdapter } from "../../src/db/adapter.js";
import { PostgresAuthStore } from "../../src/db/postgres-store.js";
import { EmailAlreadyExists } from "../../src/db/types.js";

const { TEST_AUTH_DATABASE_URL, TEST_APP_DATABASE_URL } = process.env;

describe.skipIf(!TEST_AUTH_DATABASE_URL || !TEST_APP_DATABASE_URL)("PostgresAuthStore with the PR #4 schema", () => {
  const auth = new Pool({ connectionString: TEST_AUTH_DATABASE_URL, connectionTimeoutMillis: 2000 });
  const app = new Pool({ connectionString: TEST_APP_DATABASE_URL, connectionTimeoutMillis: 2000 });
  const store = new PostgresAuthStore(auth, app);
  const suffix = randomUUID();
  const email = `player-${suffix}@example.test`;
  const otherEmail = `Other-${suffix}@Example.test`;
  const sessionEmail = `session-${suffix}@example.test`;
  const rejectedEmail = `rejected-${suffix}@example.test`;

  afterAll(async () => {
    try {
      await auth.query("DELETE FROM app.users WHERE lower(email) = ANY($1)", [[email, otherEmail.toLowerCase(), sessionEmail, rejectedEmail]]);
    } finally {
      await Promise.all([auth.end(), app.end()]);
    }
  });

  it("returns 409 for duplicate and case-variant signup, and finds the same account case-insensitively", async () => {
    const server = createApiServer({ store, origin: "https://api.example.test", authSecret: randomBytes(32).toString("base64url") });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No test server port");
      const base = `http://127.0.0.1:${address.port}/api/v1`;
      expect((await fetch(base + "/health")).status).toBe(200);
      const signup = (email: string) => fetch(base + "/auth/signup", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password: "isolated fixture password", dateOfBirth: "2000-02-29", role: "player" }),
      });
      const created = await signup(email);
      expect(created.status).toBe(201);
      const account = await created.json();
      for (const value of [email, email.toUpperCase()]) {
        const duplicate = await signup(value);
        expect(duplicate.status).toBe(409);
        expect(await duplicate.json()).toMatchObject({ error: { code: "EMAIL_IN_USE" } });
      }
      expect(await store.getUserByEmail(email.toUpperCase())).toMatchObject({ id: account.id });
      expect((await auth.query("SELECT id FROM app.sessions WHERE user_id = $1", [account.id])).rowCount).toBe(0);
      const response = await fetch(base + "/auth/login", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: email.toUpperCase(), password: "isolated fixture password", transport: "bearer" }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ transport: "bearer", session: { account } });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("stores only the SHA-256 digest while Auth.js uses the original session token", async () => {
    const adapter = createCourtsideAuthAdapter(store);
    const user = await adapter.createUser({ id: randomUUID(), email: sessionEmail, emailVerified: null });
    const sessionToken = randomBytes(32).toString("base64url");
    const digest = createHash("sha256").update(sessionToken).digest("hex");
    const session = { sessionToken, userId: user.id, expires: new Date(Date.now() + 60_000) };
    const stored = async () => (await auth.query(
      "SELECT session_token, expires FROM app.sessions WHERE user_id = $1", [user.id],
    )).rows;

    expect(await adapter.createSession(session)).toEqual(session);
    expect(await stored()).toEqual([{ session_token: digest, expires: session.expires }]);
    expect(digest).not.toBe(sessionToken);
    expect(await adapter.getSessionAndUser(sessionToken)).toEqual({ session, user });
    expect(await adapter.getSessionAndUser(digest)).toBeNull();
    const expires = new Date(Date.now() + 120_000);
    expect(await adapter.updateSession({ sessionToken: digest, expires })).toBeNull();
    expect(await adapter.updateSession({ sessionToken, expires })).toEqual({ ...session, expires });
    expect(await stored()).toEqual([{ session_token: digest, expires }]);
    await adapter.deleteSession(digest);
    expect(await stored()).toEqual([{ session_token: digest, expires }]);
    await adapter.deleteSession(sessionToken);
    expect(await adapter.getSessionAndUser(sessionToken)).toBeNull();
    expect(await stored()).toEqual([]);
  });

  it("uses isolated database principals and scopes account reads without exposing auth columns", async () => {
    const registration = { email: otherEmail, role: "player", name: null, isMinor: true, passwordHash: "fixture" } as const;
    const player = await store.register(registration);
    expect(await store.getUserByEmail(otherEmail.toLowerCase())).toMatchObject({ id: player.id });
    await expect(store.register({ ...registration, email: otherEmail.toUpperCase() }))
      .rejects.toBeInstanceOf(EmailAlreadyExists);
    expect(await store.getAccount(player.id)).toMatchObject({ email: player.email, isMinor: true, roles: ["player"] });
    expect(await store.getAccount(randomUUID())).toBeNull();
    expect((await auth.query("SELECT pg_has_role(current_user, 'courtside_app', 'MEMBER') AS member")).rows[0].member).toBe(false);
    expect((await app.query("SELECT pg_has_role(current_user, 'courtside_auth', 'MEMBER') AS member")).rows[0].member).toBe(false);
    expect((await app.query("SELECT id FROM app.users WHERE id = $1", [player.id])).rowCount).toBe(0);
    const client = await app.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_user_id', $1, true)", [player.id]);
      expect((await client.query("SELECT id FROM app.users")).rows).toEqual([{ id: player.id }]);
      expect((await client.query("SELECT user_id FROM app.player_profiles WHERE user_id = $1", [player.id])).rowCount).toBe(0);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    await expect(app.query("SELECT password_hash FROM app.users")).rejects.toMatchObject({ code: "42501" });
    await expect(app.query("SELECT session_token FROM app.sessions")).rejects.toMatchObject({ code: "42501" });
  });

  it("rolls back the user if the role insert is rejected by RLS", async () => {
    const role = "admin" as "player";
    await expect(store.register({ email: rejectedEmail, role, name: null, isMinor: false, passwordHash: "fixture" }))
      .rejects.toMatchObject({ code: "42501" });
    expect(await store.getUserByEmail(rejectedEmail)).toBeNull();
  });
});
