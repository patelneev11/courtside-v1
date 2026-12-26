import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { createApiServer } from "../../src/app.js";
import { PostgresActivityStore } from "../../src/db/postgres-activity-store.js";
import { PostgresCoachStore } from "../../src/db/postgres-coach-store.js";
import { PostgresPhaseReceipts } from "../../src/db/postgres-phase-receipts.js";
import { phaseAsUser } from "../../src/db/postgres-phase-transaction.js";
import { PostgresAuthStore } from "../../src/db/postgres-store.js";

const { TEST_AUTH_DATABASE_URL, TEST_APP_DATABASE_URL, TEST_SERVICE_DATABASE_URL } = process.env;
const configured = !!(TEST_AUTH_DATABASE_URL && TEST_APP_DATABASE_URL && TEST_SERVICE_DATABASE_URL);
const pool = (connectionString: string | undefined) => new Pool({ connectionString, connectionTimeoutMillis: 2_000 });

it.skipIf(!configured)("restarts with durable private sessions, social interactions and Coach consent/tombstones", async () => {
  const auth = pool(TEST_AUTH_DATABASE_URL);
  const app = pool(TEST_APP_DATABASE_URL);
  const service = new Pool({ connectionString: TEST_SERVICE_DATABASE_URL, connectionTimeoutMillis: 2_000, max: 1 });
  const store = new PostgresAuthStore(auth, app, service);
  const termsFor = () => ({
    limits: { maxClipBytes: 1000, maxClipDurationMs: 1000, maxInputTokens: 100, maxOutputTokens: 100,
      worstCaseCallMicroUsd: 0, globalDailyCapMicroUsd: 0, globalMonthlyCapMicroUsd: 0 },
    userAllowance: { monthlyAnalyses: 3, monthlySpendCapMicroUsd: 0 },
  });
  async function caller(isMinor = false) {
    const { id } = await store.register({
      email: `${randomUUID()}@example.test`, role: "player", name: "Player", isMinor,
      ageScreenedAt: new Date(), passwordHash: "",
    });
    const token = randomBytes(32).toString("base64url");
    await store.createSession({ userId: id, sessionToken: token, expires: new Date(Date.now() + 600_000) });
    return { id, authorization: `Bearer ${token}` };
  }
  async function serve<T>(run: (base: string) => Promise<T>) {
    const server = createApiServer({
      store, origin: "http://127.0.0.1", authSecret: "phase-postgres-integration",
      activity: new PostgresActivityStore(app, service), phaseReceipts: new PostgresPhaseReceipts(service),
      postgresCoach: new PostgresCoachStore(app, service), coach: { termsFor },
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No API address");
      return await run(`http://127.0.0.1:${address.port}/api/v1`);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
  function request(base: string, path: string, user: { authorization: string }, method = "GET",
    body?: unknown, key = randomUUID().toString()) {
    return fetch(base + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { authorization: user.authorization, "content-type": "application/json", "idempotency-key": key },
    });
  }
  async function status(response: Promise<Response>, expected: number) {
    const result = await response;
    if (result.status !== expected) throw new Error(`${result.status} at ${result.url}: ${await result.text()}`);
    return result;
  }
  try {
    const [owner, other, minor] = await Promise.all([caller(), caller(), caller(true)]);
    const session = { startsAt: "2026-02-01T10:00:00Z", endsAt: "2026-02-01T11:00:00Z" };
    const consent = { policyVersion: "v1", video: true, health: true };
    const upload = { sizeBytes: 50, contentType: "video/mp4" };
    const clubId = randomUUID();
    await service.query(`INSERT INTO app.clubs (id, name, address, city, state, zip, timezone, is_public)
      VALUES ($1, 'Phase fixture', '1 Fixture Way', $2, 'TX', '78701', 'UTC', true)`, [clubId, clubId]);
    const ids = await serve(async (base) => {
      expect(await (await status(request(base, "/sessions", owner), 200)).json()).toEqual({ items: [], nextCursor: null });
      const { id: sessionId } = await (await status(request(base, "/sessions", owner, "POST", session, "session"), 201)).json();
      const { id: postId } = await (await status(request(base, "/feed", owner, "POST", { text: "Practice", visibility: "community" }), 201)).json();
      await status(request(base, `/feed/posts/${postId}/kudos`, other, "PUT"), 204);
      await status(request(base, `/feed/posts/${postId}/comments`, other, "POST", { text: "Nice session" }), 201);
      await status(request(base, "/feed", minor, "POST", { text: "Minor", visibility: "community" }), 403);
      await status(request(base, "/leaderboards/me/visibility", owner, "PUT", { visible: true }), 200);
      expect(await (await status(request(base, `/leaderboards?clubId=${clubId}`, owner), 200)).json())
        .toEqual({ items: [], nextCursor: null });
      await status(request(base, `/leaderboards?clubId=${randomUUID()}`, owner), 404);
      await status(request(base, "/ai-coach/consent", owner, "PUT", consent, "grant"), 204);
      await status(request(base, "/sessions", owner, "POST", { ...session, distanceMeters: 100 }), 403);
      const { id: clipId } = await (await status(request(base, "/ai-coach/clips/uploads", owner, "POST", upload, "upload"), 201)).json();
      const jobRequest = await status(request(base, "/ai-coach/jobs", owner, "POST", { uploadId: clipId }), 409);
      expect(await jobRequest.json()).toMatchObject({ error: { code: "CLIP_UPLOAD_INCOMPLETE" } });
      return { sessionId, postId, clipId };
    });
    await service.query("UPDATE app.clips SET status = 'ready', duration_ms = 500 WHERE id = $1", [ids.clipId]);
    const jobId = randomUUID();
    const pendingId = randomUUID();
    const hud = { durationMs: 500, frames: [], markers: [] };
    await service.query(`INSERT INTO app.ai_coach_jobs (id, user_id, kind, clip_id, idempotency_key, status, deadline_at, finished_at)
      VALUES ($1, $2, 'clip_analysis', $3, $1::uuid::text, 'succeeded', now() + interval '2 minutes', now())`,
    [jobId, owner.id, ids.clipId]);
    await service.query(`INSERT INTO app.clip_analyses (job_id, clip_id, user_id, summary, recommendations, hud)
      VALUES ($1, $2, $3, 'Practice your footwork', '[]', $4)`, [jobId, ids.clipId, owner.id, hud]);
    const { rows: [{ id: pendingClip }] } = await service.query<{ id: string }>(
      `INSERT INTO app.clips (user_id, consent_id, storage_key, content_type, size_bytes, duration_ms, status, expires_at)
        SELECT user_id, consent_id, $2, content_type, size_bytes, duration_ms, 'ready', expires_at FROM app.clips WHERE id = $1
        RETURNING id`, [ids.clipId, randomUUID()],
    );
    await service.query(`INSERT INTO app.ai_coach_jobs (id, user_id, kind, clip_id, idempotency_key, deadline_at)
      VALUES ($1, $2, 'clip_analysis', $3, $1::uuid::text, now() + interval '2 minutes')`, [pendingId, owner.id, pendingClip]);
    await serve(async (base) => {
      expect(await (await status(request(base, "/sessions", owner, "POST", session, "session"), 201)).json()).toMatchObject({ id: ids.sessionId });
      await status(request(base, `/sessions/${ids.sessionId}`, other), 404);
      expect(await (await status(request(base, `/feed/posts/${ids.postId}`, other), 200)).json())
        .toMatchObject({ kudosCount: 1, viewerHasKudos: true, commentCount: 1 });
      await phaseAsUser(app, other.id, (db) => db.query("INSERT INTO app.blocks (blocker_id, blocked_id) VALUES ($1, $2)", [other.id, owner.id]));
      await status(request(base, `/feed/posts/${ids.postId}`, other), 404);
      expect(await (await status(request(base, `/feed/posts/${ids.postId}`, owner), 200)).json()).toMatchObject({ kudosCount: 0, commentCount: 0 });
      expect(await (await status(request(base, "/leaderboards/me/visibility", owner), 200)).json()).toEqual({ visible: true });
      await status(request(base, "/leaderboards/me/visibility", owner, "PUT", { visible: false }), 200);
      expect(await (await status(request(base, "/ai-coach/jobs", owner, "POST", { uploadId: ids.clipId }), 202)).json()).toEqual({ jobId });
      expect(await (await status(request(base, `/ai-coach/jobs/${jobId}/feedback`, owner), 200)).json()).toMatchObject({ jobId, hud });
      await status(request(base, `/ai-coach/jobs/${jobId}/feedback`, other), 404);
      await status(request(base, "/ai-coach/consent", owner, "DELETE"), 204);
      await status(request(base, `/ai-coach/jobs/${jobId}/feedback`, owner), 403);
      expect(await (await status(request(base, `/ai-coach/jobs/${pendingId}`, owner), 200)).json())
        .toMatchObject({ status: "failed", failureCode: "CONSENT_REVOKED" });
      await status(request(base, "/ai-coach/consent", owner, "PUT", consent, "grant"), 204);
      await status(request(base, "/ai-coach/clips/uploads", owner, "POST", upload, "upload"), 403);
      await status(request(base, `/ai-coach/clips/${ids.clipId}`, other, "DELETE"), 404);
      await status(request(base, `/ai-coach/clips/${ids.clipId}`, owner, "DELETE", undefined, "clip-delete"), 204);
      await phaseAsUser(app, owner.id, (db) => db.query(
        "INSERT INTO app.consent_records (user_id, purpose, policy_version) VALUES ($1, 'health_data', 'test')", [owner.id],
      ));
      const { rows: [provider] } = await service.query<{ manual: boolean }>(`SELECT pg_get_constraintdef(oid) LIKE '%manual%' AS manual
        FROM pg_constraint WHERE conrelid = 'app.session_health_metrics'::regclass AND conname = 'session_health_metrics_provider_check'`);
      const metric = await status(request(base, "/sessions", owner, "POST", { ...session, distanceMeters: 100 }), provider.manual ? 201 : 503);
      if (provider.manual) expect(await metric.json()).toMatchObject({ distanceMeters: 100 });
    });
    await serve(async (base) => {
      await status(request(base, `/ai-coach/clips/${ids.clipId}`, owner, "DELETE", undefined, "clip-delete"), 204);
      await status(request(base, `/ai-coach/clips/${ids.clipId}`, owner, "DELETE"), 404);
    });
    expect((await service.query("SELECT status FROM app.clips WHERE id = $1", [ids.clipId])).rows).toEqual([{ status: "deleted" }]);
    expect((await service.query("SELECT response_body FROM app.idempotency_keys WHERE user_id = $1 AND operation = 'phase:POST:/api/v1/sessions'",
      [owner.id])).rows).toContainEqual({ response_body: { status: 201, location: `/api/v1/sessions/${ids.sessionId}` } });
    await expect(service.query("SELECT * FROM app.session_health_metrics")).rejects.toMatchObject({ code: "42501" });
    expect((await service.query("SELECT relforcerowsecurity AS forced FROM pg_class WHERE oid = 'app.session_health_metrics'::regclass"))
      .rows).toEqual([{ forced: true }]);
  } finally {
    await Promise.all([auth.end(), app.end(), service.end()]);
  }
}, 20_000);
