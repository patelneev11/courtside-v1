import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  FEEDBACK_TEMPLATES, InMemoryQueue, MockClipProvider, processDelivery,
  type AdmissionTerms, type ClipAnalysisResult, type ClipProvider, type JobStore,
} from "@courtside/ai-coach";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { createApiServer } from "../../src/app.js";
import { PostgresCoachJobStore, type CoachWorkerStore } from "../../src/db/postgres-coach-jobs.js";
import { PostgresCoachStore } from "../../src/db/postgres-coach-store.js";
import { PostgresPhaseReceipts } from "../../src/db/postgres-phase-receipts.js";
import { phaseAsUser } from "../../src/db/postgres-phase-transaction.js";
import { PostgresAuthStore } from "../../src/db/postgres-store.js";

const { TEST_AUTH_DATABASE_URL, TEST_APP_DATABASE_URL, TEST_SERVICE_DATABASE_URL } = process.env;
const configured = !!(TEST_AUTH_DATABASE_URL && TEST_APP_DATABASE_URL && TEST_SERVICE_DATABASE_URL);

describe.skipIf(!configured)("Postgres AI Coach stores with migration 0004", () => {
  const options = (connectionString: string | undefined) => ({ connectionString, connectionTimeoutMillis: 2_000 });
  const auth = new Pool(options(TEST_AUTH_DATABASE_URL));
  const app = new Pool(options(TEST_APP_DATABASE_URL));
  const service = new Pool(options(TEST_SERVICE_DATABASE_URL));
  const users = new PostgresAuthStore(auth, app, service);
  const coach = new PostgresCoachStore(app, service);
  const jobs = new PostgresCoachJobStore(service, { maxInputTokens: 100, maxOutputTokens: 100 });
  const owners: string[] = [];
  // Global caps span users, so each run accounts in its own far-future month.
  const year = randomInt(2100, 9000);
  const noon = (month: number, day = 10) => Date.UTC(year, month, day, 12);

  const terms = (limits: Partial<AdmissionTerms["limits"]> = {}, allowance: Partial<AdmissionTerms["userAllowance"]> = {}) => ({
    limits: {
      maxClipBytes: 1000, maxClipDurationMs: 1000, maxInputTokens: 100, maxOutputTokens: 100,
      worstCaseCallMicroUsd: 10, globalDailyCapMicroUsd: 1000, globalMonthlyCapMicroUsd: 2000, ...limits,
    },
    userAllowance: { monthlyAnalyses: 10, monthlySpendCapMicroUsd: 1000, ...allowance },
  });

  afterAll(async () => {
    if (owners.length) await service.query(
      `UPDATE app.ai_coach_jobs SET status = 'expired' WHERE user_id = ANY($1) AND status IN ('queued', 'running')`, [owners],
    );
    await Promise.all([auth.end(), app.end(), service.end()]);
  });

  async function player() {
    const { id } = await users.register({
      email: `${randomUUID()}@example.test`, role: "player", name: "Player", isMinor: false,
      ageScreenedAt: new Date(), passwordHash: "",
    });
    const token = randomBytes(32).toString("base64url");
    await users.createSession({ userId: id, sessionToken: token, expires: new Date(Date.now() + 600_000) });
    owners.push(id);
    return { id, authorization: `Bearer ${token}` };
  }

  async function readyClip(owner: string) {
    await coach.grant(owner, randomUUID());
    const consent = await coach.requireConsent(owner);
    const { id } = await coach.upload(owner, consent, { sizeBytes: 50, contentType: "video/mp4" });
    await service.query("UPDATE app.clips SET status = 'ready', duration_ms = 500 WHERE id = $1", [id]);
    return id;
  }

  async function admitted(now: number, admission = terms()) {
    const { id } = await player();
    const result = await coach.admit(id, await readyClip(id), admission, now);
    if (!("jobId" in result)) throw new Error(result.reason);
    return { owner: id, jobId: result.jobId };
  }

  const ledger = async (jobId: string) => (await service.query(
    "SELECT attempt, cost_microusd::int AS cost FROM app.ai_coach_spend_ledger WHERE job_id = $1 ORDER BY attempt", [jobId],
  )).rows;
  const job = async (jobId: string) => (await service.query("SELECT * FROM app.ai_coach_jobs WHERE id = $1", [jobId])).rows[0];
  const grants = async (owner: string) => (await service.query(
    `SELECT purpose, consumed_grant_key AS key, revoked_at IS NULL AS active FROM app.consent_records
      WHERE user_id = $1 ORDER BY purpose`, [owner],
  )).rows;

  const success: ClipAnalysisResult = {
    feedback: [FEEDBACK_TEMPLATES.early_turn],
    safety: { statedInjuryCount: 0, professionalReferral: false },
    strokes: [{
      type: "forehand", contactPointHeightCm: 90, racketHeadSpeedKph: 90,
      angles: { shoulderRotationDeg: 80, hipTurnDeg: 40, kneeBendDeg: 30 },
      phases: [{ name: "unit_turn", atMs: 50 }, { name: "contact", atMs: 100 }, { name: "follow_through", atMs: 150 }],
      swingPath: [{ atMs: 50, x: 0.2, y: 0.5 }, { atMs: 100, x: 0.5, y: 0.5 }],
    }],
  };

  it("records both grants and never restores them from a consumed key", async () => {
    const { id } = await player();
    await coach.grant(id, "first");
    expect(await grants(id)).toEqual([
      { purpose: "ai_coach_health_data", key: "first", active: true },
      { purpose: "video_analysis", key: "first", active: true },
    ]);
    await coach.revoke(id);
    await coach.grant(id, "first");
    expect((await grants(id)).map(({ active }) => active)).toEqual([false, false]);
    await expect(coach.requireConsent(id)).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    await coach.grant(id, "second");
    await expect(coach.requireConsent(id)).resolves.toEqual(expect.any(String));
    await phaseAsUser(app, id, (db) => db.query(
      "UPDATE app.consent_records SET revoked_at = now() WHERE purpose = 'ai_coach_health_data'",
    ));
    await expect(coach.requireConsent(id)).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
  });

  it("admits over HTTP once, maps capacity errors, and lets a rejected key retry", async () => {
    const [owner, second] = [await player(), await player()];
    let current: AdmissionTerms = terms({ worstCaseCallMicroUsd: 0 }, { monthlyAnalyses: 1 });
    const server = createApiServer({
      store: users, origin: "http://127.0.0.1", authSecret: "phase-postgres-integration",
      phaseReceipts: new PostgresPhaseReceipts(service), postgresCoach: coach, coach: { termsFor: () => current },
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address() as { port: number };
    const post = (user: { authorization: string }, uploadId: string, key: string = randomUUID()) =>
      fetch(`http://127.0.0.1:${address.port}/api/v1/ai-coach/jobs`, {
        method: "POST", body: JSON.stringify({ uploadId }),
        headers: { authorization: user.authorization, "content-type": "application/json", "idempotency-key": key },
      });
    try {
      const clip = await readyClip(owner.id);
      const first = await post(owner, clip, "admit");
      expect(first.status).toBe(202);
      const { jobId } = await first.json() as { jobId: string };
      expect(first.headers.get("location")).toBe(`/api/v1/ai-coach/jobs/${jobId}`);
      expect(await (await post(owner, clip, "admit")).json()).toEqual({ jobId });
      expect(await (await post(owner, clip)).json()).toEqual({ jobId });
      expect(await job(jobId)).toMatchObject({
        status: "queued", published_at: null, admitted_daily_limit_microusd: "1000", admitted_monthly_limit_microusd: "2000",
      });

      const extra = await readyClip(owner.id);
      const quota = await post(owner, extra, "over");
      expect([quota.status, await quota.json()]).toMatchObject([429, { error: { code: "AI_COACH_QUOTA_EXHAUSTED" } }]);
      expect(Number(quota.headers.get("retry-after"))).toBeGreaterThan(0);

      current = terms({}, { monthlySpendCapMicroUsd: 19 });
      const otherClip = await readyClip(second.id);
      const capped = await post(second, otherClip, "cap");
      expect([capped.status, await capped.json()]).toMatchObject([429, { error: { code: "AI_COACH_USER_SPEND_CAP" } }]);
      expect(capped.headers.get("retry-after")).not.toBeNull();
      current = terms({ globalDailyCapMicroUsd: 0 });
      const global = await post(second, otherClip, "cap");
      expect([global.status, await global.json()]).toMatchObject([503, { error: { code: "AI_COACH_CAPACITY_UNAVAILABLE" } }]);
      expect((await service.query("SELECT id FROM app.ai_coach_jobs WHERE clip_id = ANY($1)", [[extra, otherClip]])).rows).toEqual([]);
      current = terms({ worstCaseCallMicroUsd: 0 });
      expect((await post(second, otherClip, "cap")).status).toBe(202);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("counts open reservations against daily and monthly caps, including concurrent admissions", async () => {
    const limits = terms({ globalDailyCapMicroUsd: 20, globalMonthlyCapMicroUsd: 40 });
    const contenders = await Promise.all([player(), player()]);
    const clips = await Promise.all(contenders.map(({ id }) => readyClip(id)));
    const results = await Promise.all(contenders.map(({ id }, i) => coach.admit(id, clips[i], limits, noon(1))));
    expect(results.filter((result) => "jobId" in result)).toHaveLength(1);
    expect(results).toContainEqual({ reason: "global_daily_cap" });

    const { jobId } = await admitted(noon(2), limits);
    await jobs.claim(jobId, "w", noon(2), 1000);
    await jobs.startAttempt(jobId, "w", noon(2));
    await jobs.settleCall(jobId, "w", 1, 10, noon(2));
    await jobs.finish(jobId, "w", { status: "failed", reason: "provider_error" }, noon(2));
    // 10 settled today leaves 10 of the daily cap, less than one two-call reservation.
    const blocked = await player();
    const clip = await readyClip(blocked.id);
    expect(await coach.admit(blocked.id, clip, limits, noon(2))).toEqual({ reason: "global_daily_cap" });
    await admitted(noon(2, 11), limits);
    const monthly = terms({ globalMonthlyCapMicroUsd: 40 });
    expect(await coach.admit(blocked.id, clip, monthly, noon(2, 11) + 1)).toEqual({ reason: "global_monthly_cap" });
  });

  it("leases, backs off, settles each attempt once and publishes feedback", async () => {
    const now = noon(3);
    const { owner, jobId } = await admitted(now);
    expect(await jobs.pendingOutbox()).toContain(jobId);
    await jobs.markPublished(jobId);
    expect(await jobs.pendingOutbox()).not.toContain(jobId);

    expect(await jobs.claim(jobId, "a", now, 1000)).toMatchObject({ kind: "claimed", job: { userId: owner, attempts: 0 } });
    expect(await jobs.claim(jobId, "b", now, 1000)).toEqual({ kind: "leased" });
    expect(await jobs.startAttempt(jobId, "b", now)).toBeNull();
    expect(await jobs.startAttempt(jobId, "a", now)).toMatchObject({ attempts: 1 });
    expect(await jobs.settleCall(jobId, "a", 2, 3, now)).toBe(false);
    expect(await jobs.settleCall(jobId, "a", 1, 3, now)).toBe(true);
    expect(await jobs.settleCall(jobId, "a", 1, 3, now)).toBe(false);
    expect(await jobs.release(jobId, "a", now + 5000, now)).toBe(true);
    expect(await jobs.claim(jobId, "b", now + 100, 1000)).toEqual({ kind: "backoff", retryAt: now + 5000 });

    expect((await jobs.claim(jobId, "b", now + 5000, 1000)).kind).toBe("claimed");
    expect(await jobs.startAttempt(jobId, "b", now + 5000)).toMatchObject({ attempts: 2 });
    expect(await jobs.startAttempt(jobId, "b", now + 5000)).toBeNull();
    expect(await jobs.finish(jobId, "a", { status: "succeeded", result: success }, now + 5000)).toBe(false);
    expect(await jobs.finish(jobId, "b", { status: "succeeded", result: success }, now + 5000)).toBe(true);
    // The unsettled second call is charged its worst case.
    expect(await ledger(jobId)).toEqual([{ attempt: 1, cost: 3 }, { attempt: 2, cost: 10 }]);
    expect(await job(jobId)).toMatchObject({ status: "succeeded", next_retry_at: null, lease_owner: null });
    expect(await coach.feedback(owner, jobId)).toMatchObject({ summary: FEEDBACK_TEMPLATES.early_turn });
    expect(await jobs.claim(jobId, "b", now + 6000, 1000)).toEqual({ kind: "done" });
  });

  const mock = new MockClipProvider({
    usage: { inputTokens: 1, outputTokens: 1, modelCostMicroUsd: 2, videoCostMicroUsd: 1 },
  });

  it.each([500, 499])("persists the measured CV HUD only when its duration %i matches the clip", async (durationMs) => {
    const now = noon(3);
    const { owner, jobId } = await admitted(now);
    const unavailable = { measurementStatus: "unavailable", value: null } as const;
    const hud: NonNullable<ClipAnalysisResult["hud"]> = {
      schemaVersion: "cv_v1", durationMs,
      videoMetadata: { durationMs, fps: 30, width: 640, height: 480, frameCount: 1, supportsByteRanges: true },
      poseFrames: [{ frameIndex: 0, timestampMs: 0, landmarks: [{ name: "right_wrist", x: 0.25, y: 0.5, confidence: 0.9 }] }],
      frames: [{ offsetMs: 0, points: [{ landmark: "right_wrist", x: 0.25, y: 0.5 }], angles: [], racketHeadSpeedMps: null }],
      markers: [], strokePhases: [],
      biomechanics: {
        hipRotationDeg: unavailable, shoulderRotationDeg: unavailable, kneeBendDeg: unavailable, elbowExtensionDeg: unavailable,
        contactPointHeightM: unavailable, tossOffsetM: unavailable, racketHeadSpeedMps: unavailable, kineticChainTiming: unavailable,
      },
    };
    expect((await jobs.claim(jobId, "cv", now, 1000)).kind).toBe("claimed");
    await jobs.finish(jobId, "cv", { status: "succeeded", result: { ...success, strokes: [], hud } }, now);
    const { rows } = await service.query(
      `SELECT timestamp_ms, landmarks FROM app.clip_analysis_frames
        WHERE analysis_id = (SELECT id FROM app.clip_analyses WHERE job_id = $1)`, [jobId],
    );
    if (durationMs === 500) {
      expect(await coach.feedback(owner, jobId)).toMatchObject({ hud });
      expect((await service.query("SELECT playstyle FROM app.clip_analyses WHERE job_id = $1", [jobId])).rows)
        .toEqual([{ playstyle: "all_court" }]);
      expect(rows).toEqual([{ timestamp_ms: 0, landmarks: [{ joint: "right_wrist", x: 0.25, y: 0.5 }] }]);
    } else {
      expect(await job(jobId)).toMatchObject({ status: "failed", failure_code: "invalid_result" });
      expect(rows).toEqual([]);
    }
  });

  /** Runs the reference worker over a job admitted now, so global caps must not interfere. */
  async function work(analyze: (owner: string) => ClipProvider["analyze"]) {
    const now = Date.now();
    const large = { globalDailyCapMicroUsd: 1e12, globalMonthlyCapMicroUsd: 1e12 };
    const { owner, jobId } = await admitted(now, terms(large));
    await service.query(
      "UPDATE app.clips SET duration_ms = 2000 WHERE id = (SELECT clip_id FROM app.ai_coach_jobs WHERE id = $1)", [jobId],
    );
    const queue = new InMemoryQueue({ maxReceiveCount: 3, visibilityTimeoutSeconds: 1 });
    await queue.send(JSON.stringify({ jobId }));
    await processDelivery({
      workerId: "worker", store: jobs as CoachWorkerStore as JobStore, queue, retryBackoffMs: 10, onEvent: () => {},
      provider: jobs.providerForWorker({ mode: "mock", analyze: analyze(owner) }),
    }, (await queue.receive())!);
    return { owner, jobId, queue };
  }

  it("runs the reference worker from claim to published feedback", async () => {
    const { owner, jobId, queue } = await work(() => (input) => mock.analyze(input));
    expect(await job(jobId)).toMatchObject({ status: "succeeded", attempts: 1 });
    expect(await ledger(jobId)).toEqual([{ attempt: 1, cost: 3 }]);
    expect(await coach.feedback(owner, jobId)).toMatchObject({ summary: FEEDBACK_TEMPLATES.early_turn });
    expect(queue.size).toBe(0);
  });

  it.each([
    ["worker-supplied style", "counterpuncher", "counterpuncher"],
    ["invalid style", "invalid_style", "serve_and_volley"],
    ["omitted style", undefined, "serve_and_volley"],
  ])("persists validated playstyle through the reference worker: %s", async (_case, playstyle, expected) => {
    const { jobId } = await work(() => async (input) => {
      const response = await mock.analyze(input);
      const stroke = success.strokes[0];
      return { ...response, result: JSON.stringify({
        feedback: ["early_turn"], playstyle,
        strokes: [{ ...stroke, type: "serve" }, { ...stroke, type: "volley" }],
      }) };
    });
    expect(await job(jobId)).toMatchObject({ status: "succeeded" });
    expect((await service.query("SELECT playstyle FROM app.clip_analyses WHERE job_id = $1", [jobId])).rows)
      .toEqual([{ playstyle: expected }]);
  });

  it("does not persist a supplied playstyle when the worker rejects the remaining result", async () => {
    const { jobId } = await work(() => async (input) => ({
      ...await mock.analyze(input),
      result: JSON.stringify({ feedback: ["early_turn"], strokes: success.strokes, playstyle: "all_court", unexpected: true }),
    }));
    expect(await job(jobId)).toMatchObject({ status: "failed", failure_code: "invalid_result" });
    expect((await service.query("SELECT playstyle FROM app.clip_analyses WHERE job_id = $1", [jobId])).rows).toEqual([]);
  });

  it("charges a call to the day and month it started, not when it settled or was swept", async () => {
    const start = Date.UTC(year, 8, 30, 23, 59, 59);
    const after = start + 2000;
    const recorded = async (jobId: string) => (await service.query<{ recorded_at: Date }>(
      "SELECT recorded_at FROM app.ai_coach_spend_ledger WHERE job_id = $1 ORDER BY attempt", [jobId],
    )).rows.map((row) => row.recorded_at.getTime());

    const settled = await admitted(start);
    await jobs.claim(settled.jobId, "a", start, 60_000);
    await jobs.startAttempt(settled.jobId, "a", start);
    expect(await jobs.settleCall(settled.jobId, "a", 1, 3, after)).toBe(true);
    expect(await recorded(settled.jobId)).toEqual([start]);

    const retried = await admitted(start);
    await jobs.claim(retried.jobId, "a", start, 1000);
    await jobs.startAttempt(retried.jobId, "a", start);
    // Worker a dies; b takes over the expired lease and dies too.
    await jobs.claim(retried.jobId, "b", after, 1000);
    expect(await jobs.startAttempt(retried.jobId, "b", after)).toMatchObject({ attempts: 2, committedMicroUsd: 20 });
    await jobs.expireOverdue(start + 120_000);
    expect(await recorded(retried.jobId)).toEqual([start, after]);
  });

  it.each([
    { period: "daily", cap: "globalDailyCapMicroUsd", reason: "global_daily_cap", month: 0, day: 16 },
    { period: "monthly", cap: "globalMonthlyCapMicroUsd", reason: "global_monthly_cap", month: 2, day: 1 },
  ])("counts an unledgered new-period call against the $period cap before and after the sweep",
    async ({ cap, reason, month, day }) => {
      const midnight = Date.UTC(year + 1, month, day);
      const { jobId } = await admitted(midnight - 1000);
      expect(await jobs.claim(jobId, "w", midnight, 1000)).toMatchObject({ kind: "claimed" });
      expect(await jobs.startAttempt(jobId, "w", midnight)).toMatchObject({ committedMicroUsd: 10 });
      const next = await player();
      const clip = await readyClip(next.id);
      const afterDeadline = midnight + 120_000;
      const limits = terms({ [cap]: 25 });

      expect(await ledger(jobId)).toEqual([]);
      expect(await coach.admit(next.id, clip, limits, afterDeadline)).toEqual({ reason });
      await coach.expireOverdue(jobId, afterDeadline);
      expect(await ledger(jobId)).toEqual([{ attempt: 1, cost: 10 }]);
      expect(await coach.admit(next.id, clip, limits, afterDeadline)).toEqual({ reason });
      expect(await coach.admit(next.id, clip, terms({ [cap]: 30 }), afterDeadline))
        .toMatchObject({ jobId: expect.any(String) });
    });

  it.each([
    { period: "daily", cap: "globalDailyCapMicroUsd", month: 3, day: 16 },
    { period: "monthly", cap: "globalMonthlyCapMicroUsd", month: 5, day: 1 },
  ])("only carries unused reservation into the new $period period for a live prior-period call",
    async ({ cap, month, day }) => {
      const midnight = Date.UTC(year + 1, month, day);
      const before = midnight - 1000;
      const { jobId } = await admitted(before);
      expect(await jobs.claim(jobId, "w", before, 60_000)).toMatchObject({ kind: "claimed" });
      expect(await jobs.startAttempt(jobId, "w", before)).toMatchObject({ committedMicroUsd: 10 });
      const next = await player();
      const clip = await readyClip(next.id);

      expect(await ledger(jobId)).toEqual([]);
      expect(await coach.admit(next.id, clip, terms({ [cap]: 30 }), midnight))
        .toMatchObject({ jobId: expect.any(String) });
    });

  it("stops work after consent withdrawal and still records the charge", async () => {
    const now = noon(4);
    const { owner, jobId } = await admitted(now);
    await jobs.claim(jobId, "a", now, 1000);
    await jobs.startAttempt(jobId, "a", now);
    await coach.revoke(owner);
    await coach.grant(owner, randomUUID());
    expect(await jobs.settleCall(jobId, "a", 1, 7, now)).toBe(false);
    expect(await jobs.finish(jobId, "a", { status: "succeeded", result: success }, now)).toBe(false);
    expect(await job(jobId)).toMatchObject({ status: "failed", failure_code: "CONSENT_REVOKED" });
    expect(await ledger(jobId)).toEqual([{ attempt: 1, cost: 7 }]);
  });

  it("settles an in-flight call after its clip is purged and metadata is no longer visible", async () => {
    const now = noon(4);
    const { owner, jobId } = await admitted(now);
    const claim = await jobs.claim(jobId, "a", now, 1000);
    expect(claim).toMatchObject({ kind: "claimed", job: { clip: { sizeBytes: 50, durationMs: 500 } } });
    if (claim.kind !== "claimed") throw new Error("Job was not claimed");
    const { uploadId } = claim.job.clip;
    await jobs.startAttempt(jobId, "a", now);
    await coach.drop(owner, uploadId, "clip");
    await service.query("SELECT app.purge_clip($1)", [uploadId]);
    expect((await service.query("SELECT size_bytes FROM app.clip_upload_metadata($1)", [uploadId])).rows).toEqual([]);

    expect(await jobs.settleCall(jobId, "a", 1, 7, now)).toBe(false);
    expect(await ledger(jobId)).toEqual([{ attempt: 1, cost: 7 }]);
  });

  it("charges an in-flight call that returns no usage after consent withdrawal", async () => {
    const { jobId } = await work((owner) => async (input) => {
      await coach.revoke(owner);
      return { ...await mock.analyze(input), usage: undefined as never };
    });
    expect(await job(jobId)).toMatchObject({ status: "failed", failure_code: "CONSENT_REVOKED" });
    expect(await ledger(jobId)).toEqual([{ attempt: 1, cost: 10 }]);
  });

  it("charges a revoked call on release, or in the sweep if its worker never returns", async () => {
    const now = noon(8);
    const [released, lost] = [await admitted(now), await admitted(now)];
    for (const { owner, jobId } of [released, lost]) {
      await jobs.claim(jobId, "a", now, 1000);
      await jobs.startAttempt(jobId, "a", now);
      await coach.revoke(owner);
    }
    expect(await jobs.release(released.jobId, "b", now + 10, now)).toBe(false);
    expect(await ledger(released.jobId)).toEqual([]);
    expect(await jobs.release(released.jobId, "a", now + 10, now)).toBe(false);
    expect(await ledger(released.jobId)).toEqual([{ attempt: 1, cost: 10 }]);

    await jobs.expireOverdue(now + 119_999);
    expect(await ledger(lost.jobId)).toEqual([]);
    expect((await jobs.expireOverdue(now + 120_000)).map(({ id }) => id)).not.toContain(lost.jobId);
    expect(await ledger(lost.jobId)).toEqual([{ attempt: 1, cost: 10 }]);
    expect(await job(lost.jobId)).toMatchObject({ status: "failed", failure_code: "CONSENT_REVOKED" });
  });

  it("leaves a revoked job being settled to its lock holder during the sweep", async () => {
    const now = noon(9);
    const { owner, jobId } = await admitted(now);
    await jobs.claim(jobId, "a", now, 1000);
    await jobs.startAttempt(jobId, "a", now);
    await coach.revoke(owner);
    const settling = await service.connect();
    try {
      await settling.query("BEGIN");
      await settling.query("SELECT 1 FROM app.ai_coach_jobs WHERE id = $1 FOR UPDATE", [jobId]);
      await jobs.expireOverdue(now + 120_000);
      await settling.query(`INSERT INTO app.ai_coach_spend_ledger (job_id, user_id, attempt, cost_microusd)
        VALUES ($1, $2, 1, 3)`, [jobId, owner]);
      await settling.query("COMMIT");
    } finally {
      await settling.query("ROLLBACK");
      settling.release();
    }
    await jobs.expireOverdue(now + 120_000);
    expect(await ledger(jobId)).toEqual([{ attempt: 1, cost: 3 }]);
  });

  it("fails a queued job whose health grant was withdrawn", async () => {
    const { owner, jobId } = await admitted(noon(5));
    await phaseAsUser(app, owner, (db) => db.query(
      "UPDATE app.consent_records SET revoked_at = now() WHERE purpose = 'ai_coach_health_data'",
    ));
    expect(await jobs.pendingOutbox()).not.toContain(jobId);
    expect(await jobs.claim(jobId, "a", noon(5), 1000)).toEqual({ kind: "done" });
    expect(await job(jobId)).toMatchObject({ status: "failed", failure_code: "CONSENT_REVOKED" });
    expect(await ledger(jobId)).toEqual([]);
  });

  it("expires a queued delivery after its processing metadata is no longer visible", async () => {
    const { jobId } = await admitted(Date.UTC(2024, 0, 1));
    expect((await service.query("SELECT id FROM app.clip_processing_metadata($1)", [jobId])).rows).toEqual([]);
    expect(await jobs.claim(jobId, "late", Date.now(), 1000)).toEqual({ kind: "done" });
    expect(await job(jobId)).toMatchObject({ status: "expired", failure_code: "deadline_exceeded" });
  });

  it("expires overdue jobs and charges calls that never settled", async () => {
    const now = noon(6);
    const { jobId } = await admitted(now);
    await jobs.claim(jobId, "a", now, 1000);
    await jobs.startAttempt(jobId, "a", now);
    await coach.expireOverdue(jobId, now + 119_999);
    expect((await job(jobId)).status).toBe("running");
    await coach.expireOverdue(jobId, now + 120_000);
    expect(await job(jobId)).toMatchObject({ status: "expired", failure_code: "deadline_exceeded" });
    expect(await ledger(jobId)).toEqual([{ attempt: 1, cost: 10 }]);
  });

  it("releases an abandoned in_progress key only for its owner", async () => {
    const [{ id: owner }, { id: other }] = [await player(), await player()];
    const operation = "phase:POST:/api/v1/test";
    for (const user of [owner, other]) await service.query(
      `INSERT INTO app.idempotency_keys (user_id, operation, key, request_fingerprint) VALUES ($1, $2, 'stuck', 'old')`,
      [user, operation],
    );
    const receipts = new PostgresPhaseReceipts(service);
    expect(await receipts.atomic(owner, operation, randomUUID(), () => receipts.receipt("stuck"))).toBeUndefined();
    expect((await service.query("SELECT user_id FROM app.idempotency_keys WHERE key = 'stuck' AND user_id = ANY($1)",
      [[owner, other]])).rows).toEqual([{ user_id: other }]);
  });

  it("keeps the spend ledger append-only and hidden from the app role under forced RLS", async () => {
    await expect(phaseAsUser(app, randomUUID(), (db) => db.query("SELECT * FROM app.ai_coach_spend_ledger")))
      .rejects.toMatchObject({ code: "42501" });
    await expect(service.query("UPDATE app.ai_coach_spend_ledger SET cost_microusd = 0")).rejects.toMatchObject({ code: "42501" });
    await expect(service.query("DELETE FROM app.ai_coach_spend_ledger")).rejects.toMatchObject({ code: "42501" });
    expect((await service.query("SELECT relforcerowsecurity AS forced FROM pg_class WHERE oid = 'app.ai_coach_spend_ledger'::regclass"))
      .rows).toEqual([{ forced: true }]);
  });
});
