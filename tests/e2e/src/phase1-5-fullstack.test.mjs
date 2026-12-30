import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile, realpath } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, resolve, sep } from "node:path";
import { after, before, test } from "node:test";
import { chromium, devices } from "playwright";

const apiBuild = new URL("../../../services/api/dist/", import.meta.url);
const apiRequire = createRequire(new URL("../package.json", apiBuild));
const { Pool } = apiRequire("pg");
const loadApi = (file) => import(new URL(file, apiBuild));

function required(name) {
  assert.ok(process.env[name], "Set " + name + " for this explicit local run");
  return process.env[name];
}

function localUrl(name, protocol) {
  const url = new URL(required(name));
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname), name + " must be loopback");
  assert.equal(url.protocol, protocol, name + " protocol");
  return url;
}

function origin(name) {
  const url = localUrl(name, "http:");
  assert.equal(url.href, url.origin + "/", name + " must be an origin without credentials or a path");
  return url.origin;
}

const api = origin("E2E_API_BASE_URL");
const web = origin("E2E_WEB_BASE_URL");
const database = localUrl("E2E_DATABASE_URL", "postgres:").href;
const webhookSecret = required("E2E_STRIPE_WEBHOOK_SECRET");
const mobileDist = await realpath(required("E2E_MOBILE_DIST_DIR"));
const pool = new Pool({ connectionString: database, connectionTimeoutMillis: 3000, statement_timeout: 5000 });
const run = randomUUID();
const city = "E2E-" + run;
const state = "IL";
const password = randomBytes(24).toString("base64url");
const dateOfBirth = "1990-04-20";
const identity = (name, role = "player") => ({ name: "E2E " + name + " " + run, email: name + "-" + run + "@example.test",
  password, dateOfBirth, role });
const at = (hours) => new Date(Date.now() + hours * 3600_000).toISOString();
const consent = { policyVersion: "v1", health: true, video: true };
const sets = [{ playerAGames: 6, playerBGames: 2 }, { playerAGames: 6, playerBGames: 3 }];
let browser, signedInContext, player, rival, coach, clubId, matchBooking;

async function http(path, status, { actor, method = "GET", body, code, base = api, headers, raw } = {}) {
  const response = await fetch(base + "/api/v1" + path, {
    method,
    headers: {
      ...(actor && { Authorization: "Bearer " + actor.token }),
      ...(method !== "GET" && { "Idempotency-Key": randomUUID() }),
      ...(body !== undefined && { "Content-Type": "application/json" }),
      ...headers,
    },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  const data = response.status === 204 ? undefined : await response.json();
  const label = method + " " + path + ": " + (data?.error?.code ?? response.status) +
    (data?.error?.requestId ? " (" + data.error.requestId + ")" : "");
  assert.equal(response.status, status, label);
  if (code) assert.equal(data?.error?.code, code, label);
  return data;
}

const get = (actor, path, status = 200, code) => http(path, status, { actor, code });
const send = (actor, path, status, body, method = "POST", code) => http(path, status, { actor, body, method, code });

async function enrollIdentity(details) {
  const { id } = await send(null, "/auth/signup", 201, details);
  const { accessToken } = await send(null, "/auth/login", 200,
    { email: details.email, password: details.password, transport: "bearer" });
  return { id, token: accessToken, ...details };
}

async function browserContext(baseURL, options = {}) {
  const context = await browser.newContext({ ...options, baseURL, serviceWorkers: "block" });
  context.setDefaultTimeout(8000);
  await context.route("**/*", (route) => new URL(route.request().url()).origin === baseURL
    ? route.continue() : route.abort("blockedbyclient"));
  return context;
}

async function browserPage(t, baseURL, options) {
  const context = await browserContext(baseURL, options);
  t.after(() => context.close());
  return context.newPage();
}

async function signIn(page, person) {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(person.email);
  await page.getByLabel("Password").fill(password);
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url() === web + "/api/v1/auth/login" && r.request().method() === "POST"),
    page.getByRole("button", { name: /^(Sign in|Ace it)$/ }).click(),
  ]);
  assert.equal(response.status(), 200, "browser cookie login");
  await page.waitForURL("**/home");
  await page.getByRole("link", { name: "My bookings", exact: true }).waitFor();
}

async function visit(t, path, heading) {
  const page = await signedInContext.newPage();
  t.after(() => page.close());
  await page.goto(path);
  await page.getByRole("heading", { name: heading, exact: true }).waitFor();
  return page;
}

async function listen(server, port = 0) {
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

const stop = (server) => new Promise((resolve) => server.close(resolve));

before(async () => {
  const { rows: [db] } = await pool.query("SELECT current_setting('server_version_num')::int AS version");
  assert.equal(Math.trunc(db.version / 10_000), 16, "expected PostgreSQL 16");
  assert.ok((await pool.query("SELECT 1 FROM app.clubs WHERE external_provider = 'pilot'")).rowCount, "load pilot seeds");
  assert.deepEqual(await http("/health", 200), { status: "ok" });
  assert.deepEqual(await http("/health", 200, { base: web }), { status: "ok" });
  browser = await chromium.launch();
  [player, rival, coach] = await Promise.all([
    enrollIdentity(identity("player")), enrollIdentity(identity("rival")), enrollIdentity(identity("coach", "coach")),
  ]);
  for (const actor of [player, rival]) {
    await send(actor, "/profiles/player/me", 201, { displayName: actor.name, homeCity: city, homeState: state }, "PUT");
  }
  await send(coach, "/profiles/coach/me", 201, { displayName: coach.name, homeCity: city, homeState: state, isPublic: true }, "PUT");
  signedInContext = await browserContext(web);
  const page = await signedInContext.newPage();
  await signIn(page, player);
  await page.close();
});

after(async () => {
  await Promise.all([browser?.close(), pool.end()]);
});

test("Phase 1: browser signup, onboarding, cookie login/logout; auth refusals", { timeout: 30_000 }, async (t) => {
  const details = identity("onboarding");
  const page = await browserPage(t, web);
  await get(null, "/me", 401, "UNAUTHENTICATED");
  await send(null, "/auth/login", 401, { email: identity("unknown").email, password, transport: "bearer" }, "POST", "INVALID_CREDENTIALS");

  await page.goto("/sign-up");
  await page.locator('input[name="name"]').fill(details.name);
  await page.getByLabel("Email").fill(details.email);
  await page.getByLabel("Password").fill(password);
  await page.getByLabel("Date of birth").fill(dateOfBirth);
  await page.getByRole("radio", { name: /a player/ }).check();
  const [created] = await Promise.all([
    page.waitForResponse((r) => r.url() === web + "/api/v1/auth/signup" && r.request().method() === "POST"),
    page.getByRole("button", { name: "Create account" }).click(),
  ]);
  assert.equal(created.status(), 201);
  await page.waitForURL("**/home");
  await page.getByRole("link", { name: "My bookings", exact: true }).waitFor();
  const signedUp = await page.request.get("/api/v1/me");
  assert.equal(signedUp.status(), 200);
  const account = await signedUp.json();
  await send(null, "/auth/signup", 409, details, "POST", "EMAIL_IN_USE");

  await page.goto("/profile");
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL("**/sign-in");
  assert.equal((await page.request.get("/api/v1/auth/session")).status(), 401);
  assert.equal((await page.request.get("/api/v1/me")).status(), 401);
  await signIn(page, details);
  const session = await page.request.get("/api/v1/auth/session");
  const me = await page.request.get("/api/v1/me");
  assert.equal(session.status(), 200);
  assert.equal(me.status(), 200);
  assert.equal((await session.json()).account.id, account.id);
  assert.equal((await me.json()).email, details.email);
  assert.equal((await pool.query("SELECT id FROM app.users WHERE email=$1", [details.email])).rows[0].id, account.id);
});

test("Phase 2: live court inventory, paid booking webhook, cancellation and coach classes", async (t) => {
  clubId = randomUUID();
  const courtId = randomUUID();
  const paidSlot = randomUUID(), freeSlot = randomUUID(), classId = randomUUID();
  const clubName = "E2E Racquet Club " + run;
  const className = "E2E Rally Clinic " + run;
  const classCode = "e2e-" + run.slice(0, 12);
  const startsAt = at(24), endsAt = at(25), freeStart = at(26), freeEnd = at(27);
  await pool.query("INSERT INTO app.clubs (id,name,address,city,state,zip,timezone,is_public) VALUES ($1,$2,'1 Fixture Way',$3,$4,'60005','UTC',true)",
    [clubId, clubName, city, state]);
  await pool.query("INSERT INTO app.courts (id,club_id,name,surface) VALUES ($1,$2,'E2E Court','hard')", [courtId, clubId]);
  await pool.query("INSERT INTO app.court_availability (id,court_id,club_id,starts_at,ends_at,price_cents) VALUES ($1,$3,$4,$5,$6,5000),($2,$3,$4,$7,$8,0)",
    [paidSlot, freeSlot, courtId, clubId, startsAt, endsAt, freeStart, freeEnd]);
  await pool.query("INSERT INTO app.coach_classes (id,coach_id,club_id,title,class_code,starts_at,ends_at,max_players,status,is_public) VALUES ($1,$2,$3,$4,$5,$6,$7,6,'published',true)",
    [classId, coach.id, clubId, className, classCode, at(48), at(49)]);

  const page = await visit(t, "/book", "Book");
  await page.getByText(clubName, { exact: true }).waitFor();
  assert.deepEqual((await get(player, "/clubs?" + new URLSearchParams({ city, state }))).items.map(({ id }) => id), [clubId]);
  const availability = await get(player, "/clubs/" + clubId + "/availability?" + new URLSearchParams({ startsAt, endsAt }));
  assert.deepEqual(availability.items.map(({ slotRef, priceCents }) => [slotRef, priceCents]), [[paidSlot, 5000]]);

  const bookingInput = { kind: "court", clubId, slotRef: paidSlot };
  const pending = await send(player, "/bookings", 201, bookingInput);
  assert.equal(pending.status, "pending");
  assert.equal(pending.paymentState, "requires_action");
  const { rows: [hold] } = await pool.query("SELECT h.player_id,h.availability_id FROM app.court_bookings b JOIN app.court_holds h ON h.id=b.hold_id WHERE b.id=$1", [pending.id]);
  assert.deepEqual(hold, { player_id: player.id, availability_id: paidSlot });
  await send(rival, "/bookings", 409, bookingInput, "POST", "BOOKING_CONFLICT");
  const timestamp = Math.floor(Date.now() / 1000);
  const payload = JSON.stringify({ id: "evt_" + randomUUID(), type: "payment_intent.succeeded", livemode: false,
    data: { object: { id: pending.paymentAction.clientSecret.split("_secret_")[0],
      amount: pending.pricing.totalCents, currency: "usd" } } });
  const signature = createHmac("sha256", webhookSecret).update(timestamp + "." + payload).digest("hex");
  const webhook = (digest, status) => http("/webhooks/stripe", status, { method: "POST", raw: payload,
    headers: { "Stripe-Signature": "t=" + timestamp + ",v1=" + digest } });
  await webhook("0".repeat(64), 400);
  assert.equal((await get(player, "/bookings/" + pending.id)).status, "pending");
  await webhook(signature, 204);
  const confirmed = await get(player, "/bookings/" + pending.id);
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.paymentState, "succeeded");
  await page.goto("/bookings?booking=" + pending.id);
  await page.getByRole("heading", { name: "My bookings", exact: true }).waitFor();
  await page.getByRole("button", { name: "Cancel booking", exact: true }).waitFor();
  assert.equal((await send(player, "/bookings/" + pending.id + "/cancel", 200)).status, "cancelled");
  matchBooking = await send(player, "/bookings", 201, { ...bookingInput, slotRef: freeSlot });
  assert.equal(matchBooking.status, "confirmed");

  await page.goto("/coaches");
  await page.getByRole("heading", { name: "Coach directory" }).waitFor();
  await page.getByLabel("City").fill(city);
  await page.getByLabel("State").fill(state);
  await page.getByRole("button", { name: "Search coaches" }).click();
  await page.getByText(coach.name, { exact: true }).waitFor();
  assert.ok((await get(player, "/classes")).items.some((item) => item.id === classId && item.name === className));
  await send(player, "/classes/join-by-code", 404, { code: "missing-" + run.slice(0, 12) }, "POST", "CLASS_CODE_NOT_FOUND");
  const joined = await send(player, "/classes/join-by-code", 201, { code: classCode });
  assert.equal(joined.status, "confirmed");
  assert.equal(joined.item.classId, classId);
});

test("Phase 3: league enrollment, scheduling, dual scoring, Elo, standings and Gauntlet", async (t) => {
  const league = randomUUID(), season = randomUUID(), division = randomUUID(), match = randomUUID();
  const leagueName = "E2E League " + run;
  await pool.query("INSERT INTO app.leagues (id,name,city,state,is_public) VALUES ($1,$2,$3,$4,true)", [league, leagueName, city, state]);
  await pool.query("INSERT INTO app.seasons (id,league_id,name,starts_on,ends_on,status,fee_cents) VALUES ($1,$2,'E2E Season',current_date,current_date+42,'enrolling',0)", [season, league]);
  await pool.query("INSERT INTO app.divisions (id,season_id,name,format,level_min,level_max,capacity) VALUES ($1,$2,'E2E Singles','singles',2.5,5.5,8)", [division, season]);
  await pool.query("INSERT INTO app.matches (id,source,division_id,player_a_id,player_b_id) VALUES ($1,'league',$2,$3,$4)", [match, division, player.id, rival.id]);
  const page = await visit(t, "/play", "Challenge");
  await page.getByRole("tab", { name: "Leagues", exact: true }).click();
  await page.getByRole("button", { name: "View " + leagueName, exact: true }).waitFor();
  const route = "/leagues/" + league;
  assert.ok((await get(player, "/leagues?" + new URLSearchParams({ city, state }))).items.some(({ id }) => id === league));
  assert.equal((await get(player, route + "/divisions")).items[0].id, division);
  for (const actor of [player, rival]) {
    const enrollment = await send(actor, route + "/enrollments", 201);
    assert.equal(enrollment.status, "confirmed");
    assert.equal(enrollment.divisionId, division);
  }

  assert.ok(matchBooking, "phase 2 creates a confirmed court reservation for this match");
  const path = "/matches/" + match;
  const result = await send(player, path + "/schedule", 200,
    { startsAt: matchBooking.startsAt, endsAt: matchBooking.endsAt, bookingId: matchBooking.id });
  const scheduled = await send(rival, path + "/schedule/accept", 200, { proposalId: result.scheduleProposal.id });
  assert.equal(scheduled.status, "scheduled");
  assert.equal(scheduled.scheduledStartsAt, matchBooking.startsAt);
  // Move only this scheduled match into the past so the score window opens.
  await pool.query("UPDATE app.matches SET scheduled_starts_at=$2,scheduled_ends_at=$3 WHERE id=$1", [match, at(-2), at(-1)]);
  const score = path + "/score-reports";
  await send(player, score, 400, { sets: [] }, "POST", "VALIDATION_ERROR");
  const beforeRating = (await get(player, "/profiles/player/me/rating-history")).courtsideRating;
  assert.equal((await send(player, score, 200, { sets })).status, "awaiting_confirmation");
  const scored = await send(rival, score, 200, { sets });
  assert.equal(scored.status, "confirmed");
  assert.equal(scored.result.winnerUserId, player.id);
  assert.equal(scored.result.resolution, "dual_confirmation");
  const history = await get(player, "/profiles/player/me/rating-history");
  assert.ok(history.courtsideRating > beforeRating);
  assert.equal(history.items[0].matchId, match);
  assert.equal((await pool.query("SELECT 1 FROM app.rating_history WHERE match_id=$1", [match])).rowCount, 2);
  const standings = (await get(player, route + "/divisions/" + division + "/standings")).items;
  assert.equal(standings[0].displayName, player.name);
  assert.equal(standings[0].wins, 1);
  await send(player, "/leaderboards/me/visibility", 200, { visible: true }, "PUT");
  const leaderboard = (await get(rival, "/leaderboards?clubId=" + clubId)).items;
  assert.deepEqual(leaderboard.find(({ displayName }) => displayName === player.name),
    { displayName: player.name, rank: 1, courtsideRating: history.courtsideRating });

  const first = await send(player, "/gauntlet/runs", 201);
  assert.equal(first.status, "matching");
  const second = await send(rival, "/gauntlet/runs", 201);
  assert.equal(second.status, "in_progress");
  assert.equal((await get(player, "/gauntlet/runs/" + first.id)).currentMatchId, second.currentMatchId);
  const duel = "/matches/" + second.currentMatchId + "/score-reports";
  await send(rival, duel, 200, { sets });
  assert.equal((await send(player, duel, 200, { sets })).status, "confirmed");
  const progressed = await get(player, "/gauntlet/runs/" + first.id);
  assert.equal(progressed.completedMatches, 1);
  assert.equal(progressed.status, "completed");
});

test("Phase 4: activity log, feed, kudos, comments, visibility, reporting and blocking", async (t) => {
  const session = await send(player, "/sessions", 201, { startsAt: at(-3), endsAt: at(-2) });
  assert.equal((await get(player, "/sessions/" + session.id)).id, session.id);
  assert.ok((await get(player, "/sessions")).items.some(({ id }) => id === session.id));
  await send(player, "/feed", 400, { text: "" }, "POST", "VALIDATION_ERROR");
  const text = "E2E rally complete " + run;
  const post = await send(player, "/feed", 201, { text, visibility: "community" });
  const path = "/feed/posts/" + post.id;
  await send(rival, path + "/kudos", 204, undefined, "PUT");
  const comment = await send(rival, path + "/comments", 201, { text: "Nice rally!" });
  assert.equal((await get(player, path)).kudosCount, 1);
  assert.equal((await get(player, path + "/comments")).items[0].id, comment.id);
  const page = await visit(t, "/feed", "Feed");
  await page.getByText(text, { exact: true }).waitFor();
  assert.deepEqual(await send(player, "/leaderboards/me/visibility", 200, { visible: false }, "PUT"), { visible: false });
  assert.deepEqual(await get(player, "/leaderboards/me/visibility"), { visible: false });
  assert.ok(!(await get(rival, "/leaderboards?clubId=" + clubId)).items.some(({ displayName }) => displayName === player.name));
  const target = { kind: "profile", id: rival.id };
  assert.ok((await send(player, "/safety/reports", 201, { target, reason: "other", details: "Synthetic fixture " + run })).id);
  const block = await send(player, "/safety/blocks", 200, target);
  assert.ok((await get(player, "/safety/blocks")).items.some(({ id }) => id === block.id));
  await send(rival, path + "/comments", 404, { text: "Blocked request" }, "POST", "POST_NOT_FOUND");
});

test("Phase 5: standalone consent/grant behavior and offline Postgres upload-to-feedback", async (t) => {
  const page = await visit(t, "/ai-coach", "AI Coach");
  await send(player, "/ai-coach/consent", 204, consent, "PUT");
  assert.equal((await pool.query("SELECT 1 FROM app.consent_records WHERE user_id=$1 AND policy_version='ai-coach-clip:v1' AND revoked_at IS NULL", [player.id])).rowCount, 2);
  const clip = Buffer.from(await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const drawing = canvas.getContext("2d");
    const stream = canvas.captureStream(10);
    const recorder = new MediaRecorder(stream, { mimeType: "video/webm" });
    const chunks = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const stopped = new Promise((resolve) => recorder.addEventListener("stop", resolve, { once: true }));
    let frame = 0;
    const timer = setInterval(() => {
      drawing.fillStyle = frame++ % 2 ? "navy" : "white";
      drawing.fillRect(0, 0, 32, 32);
    }, 100);
    recorder.start();
    await new Promise((resolve) => setTimeout(resolve, 2000));
    clearInterval(timer);
    recorder.stop();
    await stopped;
    stream.getTracks().forEach((track) => track.stop());
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  }));
  assert.ok(clip.length > 0, "Chromium produced a synthetic WebM clip");
  const uploadInput = { contentType: "video/webm", sizeBytes: clip.length };
  const standaloneGrant = await send(player, "/ai-coach/clips/uploads", 201, uploadInput);
  const standaloneUrl = new URL(standaloneGrant.uploadUrl);
  assert.equal(standaloneUrl.origin, web);
  assert.equal(standaloneUrl.pathname, "/api/v1/ai-coach/clips/uploads/" + standaloneGrant.id);
  assert.ok(standaloneUrl.searchParams.get("grant"));
  assert.equal(standaloneGrant.contentType, uploadInput.contentType);
  t.diagnostic("Standalone AI Coach issued a local upload grant with loopback sandbox terms");

  const [
    { createApiServer }, { PostgresAuthStore }, { PostgresCoachStore }, { PostgresPhaseReceipts }, { PostgresCoachJobStore },
    { FEEDBACK_TEMPLATES, InMemoryQueue, MockClipProvider, processDelivery, publishOutbox },
  ] = await Promise.all([
    loadApi("app.js"), loadApi("db/postgres-store.js"), loadApi("db/postgres-coach-store.js"),
    loadApi("db/postgres-phase-receipts.js"), loadApi("db/postgres-coach-jobs.js"),
    import(apiRequire.resolve("@courtside/ai-coach")),
  ]);
  const rolePool = (role) => new Pool({ connectionString: database, options: "-c role=courtside_" + role,
    connectionTimeoutMillis: 3000, statement_timeout: 5000 });
  const auth = rolePool("auth"), app = rolePool("app"), service = rolePool("service");
  t.after(() => Promise.all([auth.end(), app.end(), service.end()]));
  const tokenLimits = { maxInputTokens: 100, maxOutputTokens: 100 };
  const terms = { limits: { ...tokenLimits, maxClipBytes: 100_000, maxClipDurationMs: 3000,
    worstCaseCallMicroUsd: 0, globalDailyCapMicroUsd: 1e9, globalMonthlyCapMicroUsd: 1e9 },
  userAllowance: { monthlyAnalyses: 2, monthlySpendCapMicroUsd: 0 } };
  const harness = createApiServer({
    origin: "http://127.0.0.1", authSecret: randomUUID(),
    store: new PostgresAuthStore(auth, app, service), postgresCoach: new PostgresCoachStore(app, service),
    phaseReceipts: new PostgresPhaseReceipts(service), coach: { termsFor: () => terms },
  });
  const base = await listen(harness);
  t.after(() => stop(harness));
  const coachRequest = (path, status, method = "GET", body, code) => http("/ai-coach" + path, status,
    { actor: player, base, method, body, code });
  const grant = await coachRequest("/clips/uploads", 201, "POST", uploadInput);
  const url = new URL(grant.uploadUrl);
  assert.equal(url.origin, "https://sandbox-uploads.invalid");
  assert.equal(url.pathname, "/clips/" + grant.id);
  assert.equal(grant.contentType, uploadInput.contentType);
  assert.ok(Date.parse(grant.expiresAt) > Date.now());
  await coachRequest("/jobs", 409, "POST", { uploadId: grant.id }, "CLIP_UPLOAD_INCOMPLETE");

  // Stand-in for the absent object storage upload/completion callback. Accept only this issued grant and clip.
  const uploadServer = createServer(async (request, response) => {
    if (request.method !== "PUT" || request.url !== url.pathname + url.search ||
        request.headers["content-type"] !== uploadInput.contentType ||
        request.headers["content-length"] !== String(clip.length)) {
      response.writeHead(400).end();
      return;
    }
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      assert.deepEqual(Buffer.concat(chunks), clip);
      const updated = await service.query(
        `UPDATE app.clips c SET status='ready', duration_ms=2000
          FROM app.consent_records v CROSS JOIN app.clip_upload_metadata($1) m
          WHERE c.id=$1 AND m.storage_key=$2 AND c.user_id=$3 AND v.id=c.consent_id
            AND c.status='uploading' AND c.expires_at>now()`,
        [grant.id, url.searchParams.get("grant"), player.id],
      );
      response.writeHead(updated.rowCount === 1 ? 204 : 409).end();
    } catch {
      response.writeHead(500).end();
    }
  });
  const uploadBase = await listen(uploadServer);
  t.after(() => stop(uploadServer));
  const uploaded = await fetch(uploadBase + url.pathname + url.search, {
    method: "PUT", body: clip, headers: { "Content-Type": uploadInput.contentType }, signal: AbortSignal.timeout(5000),
  });
  assert.equal(uploaded.status, 204);

  const { jobId } = await coachRequest("/jobs", 202, "POST", { uploadId: grant.id });
  assert.equal((await coachRequest("/jobs/" + jobId, 200)).status, "queued");
  const feedbackPath = "/jobs/" + jobId + "/feedback";
  await coachRequest(feedbackPath, 409, "GET", undefined, "AI_COACH_FEEDBACK_UNAVAILABLE");
  const store = new PostgresCoachJobStore(service, tokenLimits);
  const queue = new InMemoryQueue({ maxReceiveCount: 3, visibilityTimeoutSeconds: 10 });
  await publishOutbox({
    pendingOutbox: async () => (await store.pendingOutbox()).filter((id) => id === jobId),
    markPublished: (id) => store.markPublished(id),
  }, queue);
  const delivery = await queue.receive();
  assert.ok(delivery, "real Postgres outbox published this job");
  await processDelivery({
    workerId: "e2e-" + run, store, queue, retryBackoffMs: 10, onEvent: () => {},
    provider: new MockClipProvider({ usage: { inputTokens: 1, outputTokens: 1, modelCostMicroUsd: 0, videoCostMicroUsd: 0 } }),
  }, delivery);
  assert.equal(queue.size, 0);
  assert.equal((await coachRequest("/jobs/" + jobId, 200)).status, "succeeded");
  const feedback = await coachRequest(feedbackPath, 200);
  assert.equal(feedback.jobId, jobId);
  assert.equal(feedback.summary, FEEDBACK_TEMPLATES.early_turn);
  assert.equal(feedback.hud.durationMs, 2000);
  assert.ok(feedback.hud.frames.length > 0);
  assert.ok(feedback.hud.markers.some(({ phase }) => phase === "contact"));
  const playbackUrl = new URL(feedback.playbackUrl);
  assert.equal(playbackUrl.origin, "http://127.0.0.1");
  assert.equal(playbackUrl.pathname, "/api/v1/ai-coach/clips/" + grant.id + "/playback");
  assert.ok(playbackUrl.searchParams.get("grant"));
});

const assetTypes = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".ttf": "font/ttf",
  ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json" };
const mobile = "http://localhost:4000";

test("RN-Web: mobile Chromium renders and signs in through a same-origin API proxy", async (t) => {
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, mobile);
      if (url.origin !== mobile) return response.writeHead(400).end();
      if (url.pathname.startsWith("/api/v1/")) {
        const headers = new Headers();
        for (const name of ["accept", "authorization", "content-type", "cookie", "idempotency-key", "x-csrf-token"]) {
          if (request.headers[name]) headers.set(name, request.headers[name]);
        }
        if (request.headers.origin) {
          if (request.headers.origin !== mobile) return response.writeHead(403).end();
          headers.set("Origin", web);
        }
        const upstream = await fetch(api + url.pathname + url.search, {
          method: request.method, headers,
          ...(request.method !== "GET" && request.method !== "HEAD" && { body: request, duplex: "half" }),
          redirect: "error", signal: AbortSignal.timeout(8000),
        });
        const cookies = upstream.headers.getSetCookie();
        response.writeHead(upstream.status, {
          "Content-Type": upstream.headers.get("content-type") ?? "application/json",
          ...(cookies.length && { "Set-Cookie": cookies }),
        })
          .end(Buffer.from(await upstream.arrayBuffer()));
      } else {
        const file = await realpath(resolve(mobileDist, "." + (url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname))));
        if (!file.startsWith(mobileDist + sep)) return response.writeHead(404).end();
        response.writeHead(200, { "Content-Type": assetTypes[extname(file)] ?? "application/octet-stream" }).end(await readFile(file));
      }
    } catch (error) {
      response.writeHead(error.code === "ENOENT" ? 404 : 502).end();
    }
  });
  await listen(server, 4000);
  t.after(() => stop(server));
  const page = await browserPage(t, mobile, devices["Pixel 7"]);
  const uncaught = [];
  page.on("pageerror", (error) => uncaught.push(error.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Create account" }).waitFor();
  const health = await page.evaluate(async () => {
    const response = await fetch("/api/v1/health");
    return { status: response.status, body: await response.json() };
  });
  assert.deepEqual(health, { status: 200, body: { status: "ok" } });
  await page.getByRole("button", { name: "Get on court", exact: true }).tap();
  await page.getByLabel("Email, required", { exact: true }).fill(player.email);
  await page.getByLabel("Password, required", { exact: true }).fill(password);
  const [authenticated] = await Promise.all([
    page.waitForResponse((r) => r.url() === mobile + "/api/v1/auth/login" && r.request().method() === "POST"),
    page.getByRole("button", { name: "Ace it", exact: true }).tap(),
  ]);
  const login = await authenticated.json();
  assert.equal(authenticated.status(), 200, login.error?.code);
  assert.equal(login.transport, "cookie");
  assert.equal(login.session.account.id, player.id);
  await page.getByRole("tab", { name: "Book", exact: true }).waitFor();
  assert.deepEqual(uncaught, []);
});
