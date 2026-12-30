import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { Pool } from "pg";
import { afterAll, expect, it, describe } from "vitest";
import { createApiServer } from "../../src/app.js";
import { hashSessionToken } from "../../src/auth/session.js";
import { createCourtsideAuthAdapter } from "../../src/db/adapter.js";
import { PostgresAuthStore } from "../../src/db/postgres-store.js";
import { EmailAlreadyExists } from "../../src/db/types.js";
import { playerProfileInput } from "../../src/schemas/profile.js";

const { TEST_AUTH_DATABASE_URL, TEST_APP_DATABASE_URL, TEST_SERVICE_DATABASE_URL } = process.env;

it("rejects starting a Postgres store without the service pool", async () => {
  const auth = new Pool();
  const app = new Pool();
  try {
    expect(() => Reflect.construct(PostgresAuthStore, [auth, app])).toThrow("SERVICE_DATABASE_URL");
  } finally {
    await Promise.all([auth.end(), app.end()]);
  }
});

describe.skipIf(!TEST_AUTH_DATABASE_URL || !TEST_APP_DATABASE_URL || !TEST_SERVICE_DATABASE_URL)("PostgresAuthStore with the Phase 2 schema", () => {
  const auth = new Pool({ connectionString: TEST_AUTH_DATABASE_URL, connectionTimeoutMillis: 2000 });
  const app = new Pool({ connectionString: TEST_APP_DATABASE_URL, connectionTimeoutMillis: 2000 });
  const service = new Pool({ connectionString: TEST_SERVICE_DATABASE_URL, connectionTimeoutMillis: 2000 });
  const store = new PostgresAuthStore(auth, app, service);
  const sandboxStore = new PostgresAuthStore(auth, app, service, true);
  const suffix = randomUUID();
  const email = `player-${suffix}@example.test`;
  const otherEmail = `Other-${suffix}@Example.test`;
  const sessionEmail = `session-${suffix}@example.test`;
  const rejectedEmail = `rejected-${suffix}@example.test`;
  const googleEmail = `google-${suffix}@example.test`;
  const googleOtherEmail = `google-other-${suffix}@example.test`;
  const completionEmail = `google-complete-${suffix}@example.test`;

  async function googleSchema() {
    const { rows: [schema] } = await auth.query(
      `SELECT (SELECT count(*) = 2 FROM pg_attribute WHERE NOT attisdropped
               AND attrelid = 'app.users'::regclass AND attname IN ('terms_version', 'accepted_terms_at')) AS terms,
              EXISTS (
                SELECT 1 FROM pg_constraint WHERE conrelid = 'app.sessions'::regclass
                  AND confrelid = 'app.accounts'::regclass AND convalidated
                  AND pg_get_constraintdef(oid) LIKE
                    'FOREIGN KEY (oauth_account_id, user_id) REFERENCES %accounts(id, user_id)% ON DELETE CASCADE%'
              ) AS cascade`,
    );
    return { ...schema, ready: schema.terms && schema.cascade };
  }

  afterAll(async () => {
    try {
      await auth.query("DELETE FROM app.users WHERE lower(email) = ANY($1)", [
        [email, otherEmail.toLowerCase(), sessionEmail, rejectedEmail, googleEmail, googleOtherEmail, completionEmail],
      ]);
    } finally {
      await Promise.all([auth.end(), app.end(), service.end()]);
    }
  });

  it("persists Google registration atomically and consumes state once across concurrent requests", async () => {
    const registration = { role: "player", name: null, passwordHash: null, isMinor: true } as const;
    const now = new Date();
    const expiry = new Date(Date.now() + 60_000);
    const state = createHash("sha256").update(suffix).digest("hex");
    const pendingHash = createHash("sha256").update(`pending:${suffix}`).digest("hex");
    const revokedHash = createHash("sha256").update(`revoked:${suffix}`).digest("hex");
    const google = { subject: suffix, pendingHash, expiresAt: expiry };
    try {
      const input = { ...registration, email: googleEmail, emailVerified: now, ageScreenedAt: now, google,
        terms: { version: "v1", acceptedAt: now } };
      await store.revokeGoogleRegistration(revokedHash, expiry);
      await expect(store.register({ ...input, google: { ...google, pendingHash: revokedHash } }))
        .rejects.toMatchObject({ code: "PENDING_TOKEN_INVALID" });
      expect(await store.getUserByEmail(googleEmail)).toBeNull();
      expect((await Promise.all([store.consumeGoogleState(state, expiry), store.consumeGoogleState(state, expiry)]))
        .filter(Boolean)).toHaveLength(1);
      if (!(await googleSchema()).ready) {
        await expect(store.register(input)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
        expect(await store.getUserByEmail(googleEmail)).toBeNull();
        expect(await store.getUserByAccount("google", suffix)).toBeNull();
        expect((await auth.query("SELECT 1 FROM app.verification_tokens WHERE token = $1", [pendingHash])).rowCount).toBe(0);
        return;
      }
      const registrations = await Promise.allSettled([store.register(input), store.register(input)]);
      expect(registrations).toEqual(expect.arrayContaining([
        { status: "fulfilled", value: expect.objectContaining({ email: googleEmail }) },
        { status: "rejected", reason: expect.objectContaining({ code: "PENDING_TOKEN_INVALID" }) },
      ]));
      expect(await store.getUserByAccount("google", suffix)).toMatchObject({ email: googleEmail, emailVerified: now });
      expect(await store.getUserByEmail(googleEmail)).toMatchObject({ passwordHash: null, isMinor: true, ageScreenedAt: now });
      expect(await store.getUserByEmail(googleEmail)).not.toHaveProperty("dateOfBirth");
      const { rows: [acceptance] } = await auth.query(
        `SELECT terms_version AS version, accepted_terms_at AS "acceptedAt" FROM app.users WHERE email = $1`, [googleEmail],
      );
      expect(acceptance).toEqual(input.terms);
      const account = await store.getUserByAccount("google", suffix);
      expect(await store.getPlayerProfile(account!.id)).toBeNull();
      await expect(store.register({ ...input, email: googleOtherEmail, google: { ...google, pendingHash: `${pendingHash}2` } }))
        .rejects.toBeInstanceOf(EmailAlreadyExists);
      expect(await store.getUserByEmail(googleOtherEmail)).toBeNull();
    } finally {
      await auth.query("DELETE FROM app.verification_tokens WHERE token = ANY($1)", [[state, pendingHash, revokedHash]]);
    }
  });

  it("requires migration 0007 including the validated session cascade for Google registration and linked sign-in over HTTP", async () => {
    const sub = `complete-${suffix}`;
    const aud = "android-client";
    const termsVersion = "v1";
    let nonce: string;
    const server = createApiServer({
      store, origin: "http://127.0.0.1", authSecret: randomBytes(32).toString("hex"), googleTermsVersion: termsVersion,
      googleOAuthCredentialKey: randomBytes(32).toString("base64url"),
      googleOAuth: {
        config: { mobile: { idTokenAudiences: { android: aud } } },
        exchangeCode: async () => { throw new Error("Unexpected code exchange"); },
        verifyIdToken: async () => {
          const iat = Math.floor(Date.now() / 1000);
          return { iss: "https://accounts.google.com", aud, sub, nonce, iat, exp: iat + 600,
            email: completionEmail, email_verified: true };
        },
      },
    });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No test server port");
      const post = (path: string, body: unknown) => fetch(`http://127.0.0.1:${address.port}/api/v1/auth/google/${path}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      const mobile = { mode: "id_token", platform: "android" };
      async function signIn() {
        const start = await post("mobile/start", mobile);
        expect(start.status).toBe(200);
        ({ nonce } = await start.json());
        return post("mobile", { ...mobile, nonce, idToken: "provider-token" });
      }
      const pending = await signIn();
      expect(pending.status).toBe(202);
      const { pendingToken } = await pending.json();
      const migrated = (await googleSchema()).ready;
      const startedAt = Date.now();
      const response = await post("complete", { transport: "bearer", pendingToken, role: "player", dateOfBirth: "1990-01-01",
        acceptedTerms: true, termsVersion });
      if (!migrated) {
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({ error: { code: "SERVICE_UNAVAILABLE" } });
        expect(await store.getUserByEmail(completionEmail)).toBeNull();
        expect(await store.getUserByAccount("google", sub)).toBeNull();
        const linked = await store.register({ email: completionEmail, name: null, role: "player", isMinor: false, passwordHash: "fixture" });
        await store.linkAccount({ userId: linked.id, providerAccountId: sub, provider: "google", type: "oauth" });
        const issued = await signIn();
        expect(issued.status).toBe(503);
        expect(await issued.json()).toMatchObject({ error: { code: "SERVICE_UNAVAILABLE" } });
        expect((await auth.query("SELECT 1 FROM app.sessions WHERE user_id = $1", [linked.id])).rowCount).toBe(0);
        expect((await auth.query("SELECT 1 FROM app.verification_tokens WHERE identifier = $1",
          [`courtside:google:session:${hashSessionToken(sub)}`])).rowCount).toBe(0);
        return;
      }
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ transport: "bearer", accessToken: expect.any(String) });
      const { rows: [consent] } = await auth.query(
        "SELECT terms_version, accepted_terms_at FROM app.users WHERE email = $1", [completionEmail],
      );
      expect(consent.terms_version).toBe(termsVersion);
      expect(consent.accepted_terms_at.getTime()).toBeGreaterThanOrEqual(startedAt);
      expect(consent.accepted_terms_at.getTime()).toBeLessThanOrEqual(Date.now());
      expect((await signIn()).status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("does not move a Google link between accounts and revokes only its sessions on legacy and migrated schemas", async () => {
    const subject = `link-${suffix}`;
    const input = { name: null, role: "player", isMinor: false, passwordHash: null } as const;
    const addresses = [`first-${googleOtherEmail}`, `second-${googleOtherEmail}`];
    const expires = new Date(Date.now() + 60_000);
    const token = () => randomBytes(32).toString("base64url");
    const marker = `courtside:google:session:${hashSessionToken(subject)}`;
    const schema = await googleSchema();
    const sessionStore = schema.ready ? store : sandboxStore;
    try {
      const accounts = await Promise.all(addresses.map((email) => store.register({ ...input, email })));
      const sessions = await Promise.all(accounts.map(({ id }) => store.createSession({ userId: id, expires, sessionToken: token() })));
      const attached = await Promise.all(accounts.map(({ id }, i) => store.attachGoogleSubject(id, subject, sessions[i].sessionToken)));
      expect(attached.filter(Boolean)).toHaveLength(1);
      const [winner, other] = attached[0] ? sessions : [...sessions].reverse();
      expect(await store.attachGoogleSubject(winner.userId, subject, winner.sessionToken)).toBe(true);
      expect(await store.attachGoogleSubject(other.userId, subject, other.sessionToken)).toBe(false);
      expect(await store.getUserByAccount("google", subject)).toMatchObject({ id: winner.userId });
      await expect(sessionStore.createSession({ ...other, sessionToken: token() }, subject))
        .rejects.toMatchObject({ code: "UNAUTHENTICATED" });
      const { rows: [link] } = await auth.query(
        "SELECT id FROM app.accounts WHERE provider = 'google' AND provider_account_id = $1", [subject],
      );
      const first = await sessionStore.createSession({ ...winner, sessionToken: token() }, subject);
      const { rows: [provenance] } = await auth.query(
        `SELECT to_jsonb(s) ->> 'oauth_account_id' AS account,
                EXISTS (SELECT FROM app.verification_tokens v WHERE v.identifier = $1 AND v.token = s.session_token) AS marked
         FROM app.sessions s WHERE session_token = $2`, [marker, hashSessionToken(first.sessionToken)],
      );
      expect(provenance).toEqual(schema.cascade
        ? { account: link.id, marked: false }
        : { account: null, marked: true });
      const legacy = await store.createSession({ ...winner, sessionToken: token() });
      await auth.query("INSERT INTO app.verification_tokens (identifier, token, expires) VALUES ($1, $2, $3)",
        [marker, hashSessionToken(legacy.sessionToken), expires]);
      const independentSubject = `other-${subject}`;
      expect(await store.attachGoogleSubject(winner.userId, independentSubject, winner.sessionToken)).toBe(true);
      const independent = await sessionStore.createSession({ ...winner, sessionToken: token() }, independentSubject);
      for (const unlinkFirst of [false, true]) {
        expect(await store.attachGoogleSubject(winner.userId, subject, winner.sessionToken)).toBe(true);
        const prior = await sessionStore.createSession({ ...winner, sessionToken: token() }, subject);
        const racing = { ...winner, sessionToken: token() };
        const signIn = () => sessionStore.createSession(racing, subject);
        const unlink = () => store.unlinkAccount("google", subject);
        const settled = await Promise.allSettled(unlinkFirst ? [unlink(), signIn()] : [signIn(), unlink()]);
        expect(settled[unlinkFirst ? 0 : 1].status).toBe("fulfilled");
        const issued = settled[unlinkFirst ? 1 : 0];
        if (issued.status === "rejected") expect(issued.reason).toMatchObject({ code: "UNAUTHENTICATED" });
        expect(await store.getSessionAndUser(prior.sessionToken)).toBeNull();
        expect(await store.getSessionAndUser(racing.sessionToken)).toBeNull();
        expect(await store.getSessionAndUser(first.sessionToken)).toBeNull();
        expect(await store.getSessionAndUser(legacy.sessionToken)).toBeNull();
        expect(await store.getSessionAndUser(winner.sessionToken)).not.toBeNull();
        expect(await store.getSessionAndUser(other.sessionToken)).not.toBeNull();
        expect(await store.getSessionAndUser(independent.sessionToken)).not.toBeNull();
        await expect(sessionStore.createSession({ ...winner, sessionToken: token() }, subject)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
      }
      await store.unlinkAccount("google", independentSubject);
      await store.deleteSession(winner.sessionToken);
      await expect(store.attachGoogleSubject(winner.userId, subject, winner.sessionToken)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
      expect(await store.getUserByAccount("google", subject)).toBeNull();
    } finally {
      await auth.query("DELETE FROM app.verification_tokens WHERE identifier = $1", [marker]);
      await auth.query("DELETE FROM app.users WHERE email = ANY($1)", [addresses]);
    }
  });

  it("binds mobile nonces and atomically rejects concurrent code, nonce and token replays", async () => {
    const binding = "courtside:google:mobile:ios:pkce";
    const expiry = new Date(Date.now() + 60_000);
    const [nonce, otherNonce, code, token] = ["nonce", "other", "code", "token"].map((use) =>
      createHash("sha256").update(`${suffix}:${use}`).digest("hex"));
    try {
      await store.createGoogleMobileNonce(binding, nonce, expiry);
      expect(await store.checkGoogleMobileNonce("courtside:google:mobile:android:pkce", nonce, code)).toBe(false);
      const checks = await Promise.all([store.checkGoogleMobileNonce(binding, nonce, code),
        store.checkGoogleMobileNonce(binding, nonce, code)]);
      expect(checks.sort()).toEqual([false, true]);
      const uses = await Promise.all([store.consumeGoogleMobileNonce(binding, nonce, token, expiry),
        store.consumeGoogleMobileNonce(binding, nonce, token, expiry)]);
      expect(uses.sort()).toEqual([false, true]);
      expect(await store.checkGoogleMobileNonce(binding, nonce)).toBe(false);
      await store.createGoogleMobileNonce(binding, otherNonce, expiry);
      expect(await store.checkGoogleMobileNonce(binding, otherNonce, code)).toBe(false);
      expect(await store.consumeGoogleMobileNonce(binding, otherNonce, token, expiry)).toBe(false);
    } finally {
      await auth.query("DELETE FROM app.verification_tokens WHERE token = ANY($1)", [[nonce, otherNonce, code, token]]);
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
      expect(account).not.toHaveProperty("ageScreenedAt");
      const registered = await store.getUserByEmail(email);
      expect(registered?.ageScreenedAt).toBeInstanceOf(Date);
      expect((await store.getAccount(account.id))?.ageScreenedAt).toEqual(registered?.ageScreenedAt);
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
      const login = await response.json();
      expect(login).toMatchObject({ transport: "bearer", session: { account } });
      await service.query("UPDATE app.users SET age_screened_at = NULL WHERE id = $1", [account.id]);
      const publish = () => fetch(base + "/feed", {
        method: "POST",
        headers: {
          authorization: `Bearer ${login.accessToken}`, "content-type": "application/json",
          "idempotency-key": randomUUID(),
        },
        body: JSON.stringify({ text: "Stored age screening", visibility: "community" }),
      });
      const unscreened = await publish();
      expect(unscreened.status).toBe(403);
      expect(await unscreened.json()).toMatchObject({ error: { code: "AGE_INELIGIBLE" } });
      await service.query("UPDATE app.users SET age_screened_at = now() WHERE id = $1", [account.id]);
      expect((await publish()).status).toBe(201);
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

  it("leaves no profile behind if the initial rating write is denied", async () => {
    const user = await store.register({
      email: `atomic@${suffix}.example.test`, name: null, role: "player", isMinor: false, passwordHash: "fixture",
    });
    const input = playerProfileInput.parse({ provisionalSkillBand: "4.5" });
    try {
      const denied = new PostgresAuthStore(auth, app, app);
      await expect(denied.putPlayerProfile(user.id, input)).rejects.toMatchObject({ code: "42501" });
      expect(await store.getPlayerProfile(user.id)).toBeNull();
      expect(await store.putPlayerProfile(user.id, input)).toMatchObject({ created: true, profile: { courtsideRating: 1600 } });
      expect(await store.putPlayerProfile(user.id, playerProfileInput.parse({ displayName: "Updated" })))
        .toMatchObject({ created: false, profile: { displayName: "Updated", courtsideRating: 1600 } });
    } finally {
      await auth.query("DELETE FROM app.users WHERE id = $1", [user.id]);
    }
  });

  it("uses request-role RLS for owned profiles and public coach discovery, and service-only rating writes", async () => {
    const fixture = async (role: "player" | "coach", isMinor: boolean) => {
      const account = await store.register({
        email: `${randomUUID()}@${suffix}.example.test`, name: "Fixture", role, isMinor, passwordHash: "fixture",
      });
      const token = randomBytes(32).toString("base64url");
      await store.createSession({ userId: account.id, sessionToken: token, expires: new Date(Date.now() + 60_000) });
      return { id: account.id, authorization: `Bearer ${token}` };
    };
    const server = createApiServer({ store, origin: "https://api.example.test", authSecret: randomBytes(32).toString("base64url") });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No test server port");
      const player = await fixture("player", false);
      const coach = await fixture("coach", false);
      const minor = await fixture("coach", true);
      const request = (path: string, authorization: string, method = "GET", body?: unknown) =>
        fetch(`http://127.0.0.1:${address.port}/api/v1${path}`, {
          method, headers: { authorization, "content-type": "application/json" }, body: JSON.stringify(body),
        });
      const patch = await request("/me", player.authorization, "PATCH", { name: null, image: "https://example.test/a" });
      expect(patch.status).toBe(200);
      expect(await patch.json()).toMatchObject({ id: player.id, name: null, image: "https://example.test/a" });
      expect((await store.getAccount(coach.id))?.name).toBe("Fixture");
      const playerPath = "/profiles/player/me";
      expect((await request(playerPath, coach.authorization)).status).toBe(403);
      expect((await request(playerPath, player.authorization)).status).toBe(404);
      const created = await request(playerPath, player.authorization, "PUT", {
        provisionalSkillBand: "4.5", homeZip: "12345", selfReportedUtr: 11.11, selfReportedNtrp: 4.1,
      });
      expect(created.status).toBe(201);
      const rating = 1600;
      expect(await created.json()).toMatchObject({
        userId: player.id, courtsideRating: rating, homeZip: "12345", selfReportedUtr: 11.11, selfReportedNtrp: 4.1,
      });
      await expect(app.query("UPDATE app.player_profiles SET courtside_rating = 42")).rejects.toMatchObject({ code: "42501" });
      const viewer = await app.connect();
      try {
        await viewer.query("BEGIN");
        await viewer.query("SELECT set_config('app.current_user_id', $1, true)", [coach.id]);
        expect((await viewer.query("SELECT user_id FROM app.player_profiles WHERE user_id = $1", [player.id])).rowCount).toBe(0);
      } finally {
        await viewer.query("ROLLBACK");
        viewer.release();
      }
      await service.query("UPDATE app.player_profiles SET subscription_tier = 'masters' WHERE user_id = $1", [player.id]);
      expect((await request(playerPath, player.authorization, "PUT", {})).status).toBe(200);
      expect(await (await request(playerPath, player.authorization)).json()).toMatchObject({ courtsideRating: rating, homeZip: null });
      const coachPath = "/profiles/coach/me";
      expect((await request(coachPath, player.authorization)).status).toBe(403);
      expect((await request(coachPath, coach.authorization)).status).toBe(404);
      expect((await request(coachPath, coach.authorization, "PUT", {})).status).toBe(201);
      expect(await (await request(coachPath, coach.authorization)).json()).toMatchObject({ isPublic: false });
      const detail = `/coaches/${coach.id}`;
      expect((await request(detail, player.authorization)).status).toBe(404);
      const blocked = await request(coachPath, minor.authorization, "PUT", { isPublic: true });
      expect(blocked.status).toBe(403);
      expect(await blocked.json()).toMatchObject({ error: { code: "MINOR_COACH_PUBLICATION_FORBIDDEN" } });
      expect((await request(coachPath, coach.authorization, "PUT", { isPublic: true, homeCity: suffix, homeState: "TX" })).status).toBe(200);
      const listing = await request(`/coaches?city=${suffix}`, player.authorization);
      expect(listing.status).toBe(200);
      const published = await request(detail, player.authorization);
      expect(published.status).toBe(200);
      const item = await published.json();
      expect(await listing.json()).toEqual({ items: [item], nextCursor: null });
      for (const field of ["homeZip", "subscriptionTier", "stripeConnectAccountId"]) expect(item).not.toHaveProperty(field);
      expect((await request(`/coaches/${minor.id}`, player.authorization)).status).toBe(404);
      expect((await app.query("SELECT user_id FROM app.coach_directory WHERE user_id = $1", [coach.id])).rowCount).toBe(0);
      const availability = await request(detail + "/availability?startsAt=2030-01-01T10:00:00Z&endsAt=2030-01-01T11:00:00Z",
        player.authorization);
      expect(availability.status).toBe(200);
      expect(await availability.json()).toEqual({ items: [], timezone: "UTC", nextCursor: null });
      await service.query("UPDATE app.users SET age_screened_at = NULL WHERE id = $1", [coach.id]);
      expect((await store.getAccount(coach.id))?.ageScreenedAt).toBeNull();
      const unpublished = await request(coachPath, coach.authorization, "PUT", { isPublic: true });
      expect(unpublished.status).toBe(403);
      expect(await unpublished.json()).toMatchObject({ error: { code: "AGE_INELIGIBLE" } });
      expect(await (await request(`/coaches?city=${suffix}&limit=1`, player.authorization)).json())
        .toEqual({ items: [], nextCursor: null });
      expect((await request(detail, player.authorization)).status).toBe(404);
      expect((await request(detail + "/availability?startsAt=2030-01-01T10:00:00Z&endsAt=2030-01-01T11:00:00Z",
        player.authorization)).status).toBe(404);
      const entitlements = await request("/me/entitlements", player.authorization);
      expect(entitlements.status).toBe(200);
      expect(await entitlements.json()).toEqual({
        playerMembership: { tier: service ? "masters" : "qualis", billing: { provider: null, trialEndsAt: null } },
        coachMembership: null, grantedEntitlements: [],
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await auth.query("DELETE FROM app.users WHERE email LIKE $1", [`%@${suffix}.example.test`]);
    }
  });
});
