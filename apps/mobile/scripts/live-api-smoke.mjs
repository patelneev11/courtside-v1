import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createClient } from "../../../services/api/dist/client/generated.js";

const api = new URL(process.env.LIVE_API_URL ?? "invalid:");
assert(
  ["http:", "https:"].includes(api.protocol) && ["127.0.0.1", "localhost", "[::1]"].includes(api.hostname) &&
    api.pathname === "/" && !api.search && !api.hash && !api.username && !api.password,
  "Set LIVE_API_URL to the disposable loopback API origin without /api/v1.",
);
const base = api.origin + "/api/v1";
const client = createClient(base, (url, options) => {
  const headers = new Headers(options.headers);
  headers.set("Origin", api.origin);
  return fetch(url, { ...options, headers, redirect: "error", signal: AbortSignal.timeout(10_000) });
});

async function request(path, { token, method = "GET", status = 200, code, body } = {}) {
  const res = await fetch(base + path, {
    method, redirect: "error", signal: AbortSignal.timeout(10_000),
    headers: {
      Origin: api.origin, ...(token && { Authorization: "Bearer " + token }),
      ...(method !== "GET" && { "Idempotency-Key": randomUUID() }),
      ...(body !== undefined && { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = res.status === 204 ? null : await res.json();
  const actualCode = data?.error?.code;
  console.log(method, path.split("?")[0], res.status, actualCode ?? "");
  assert.equal(res.status, status, `${method} ${path}: unexpected status`);
  if (code) assert.equal(actualCode, code, `${method} ${path}: unexpected error code`);
  return data;
}

const matchCity = "Smoke " + randomUUID();
async function register(role, name) {
  const credentials = { email: randomUUID() + "@example.test", password: randomUUID() };
  const user = await client.signUp({ ...credentials, dateOfBirth: "1990-01-10", role, name });
  const result = await client.logIn({ ...credentials, transport: "bearer" });
  assert.equal(result.transport, "bearer");
  assert(result.accessToken);
  const { accessToken: token } = result;
  assert.equal((await client.getSession({ token })).account.id, user.id);
  const profile = { displayName: name, homeCity: matchCity, homeState: "IL" };
  if (role === "coach") await client.putMyCoachProfile({ ...profile, isPublic: true }, { token });
  else await client.putMyPlayerProfile({ ...profile, selfReportedNtrp: 3.5 }, { token });
  return { token, id: user.id };
}

assert.equal((await client.getHealth()).status, "ok");
const [a, b, coach] = await Promise.all([
  register("player", "Sandbox Player One"), register("player", "Sandbox Player Two"),
  register("coach", "Sandbox Coach"),
]);
console.log("PASS real signup, login, bearer sessions and profiles");

assert.equal((await client.getMyPlayerProfile(a)).userId, a.id);
assert((await client.listClubs(a)).items.length > 0);
assert((await client.listCoaches({ ...a, query: { city: matchCity, state: "IL" } })).items.some((item) => item.userId === coach.id));
const classes = await client.listClasses(a);
const clinic = classes.items.find((item) => item.name === "Saturday Rally Clinic");
assert(clinic, "Load the pilot class fixtures before running the smoke.");
const booking = await client.joinClassByCode({ code: "pilot-rally" }, { token: a.token, idempotencyKey: randomUUID() });
assert.equal((await client.getBooking(booking.id, a)).id, booking.id);
assert((await client.listBookings(a)).items.some((item) => item.id === booking.id));
console.log("PASS Book and Profile (sandbox booking created; no payment submitted)");

await request("/play", a);
const leagues = await request("/leagues", a);
const league = leagues.items.find((item) => item.name === "Northwest Suburbs Flex League");
assert(league, "Load the pilot league fixtures before running the smoke.");
const leaguePath = `/leagues/${league.id}`;
const divisions = await request(leaguePath + "/divisions", a);
const enrollment = await request(leaguePath + "/enrollments", { ...a, method: "POST", status: 201 });
assert.equal(enrollment.status, "confirmed");
assert(divisions.items.some((item) => item.id === enrollment.divisionId));
assert((await request(`${leaguePath}/divisions/${enrollment.divisionId}/standings`, a)).items.length > 0);
console.log("PASS Leagues and standings");

const runsPath = "/gauntlet/runs";
const startRun = (actor) => request(runsPath, { ...actor, method: "POST", status: 201 });
const first = await startRun(a);
assert.equal((await request(`${runsPath}/${first.id}`, a)).status, "matching");
assert.equal((await request(`${runsPath}/${first.id}/cancel`, { ...a, method: "POST" })).status, "cancelled");
const waiting = await startRun(a);
assert.equal(waiting.status, "matching");
const assigned = await startRun(b);
assert.equal(assigned.status, "in_progress");
assert(assigned.currentMatchId);
assert.equal((await request(`${runsPath}/${waiting.id}`, a)).currentMatchId, assigned.currentMatchId);
const matchPath = `/matches/${assigned.currentMatchId}`;
await request(matchPath, a);
const sets = [{ playerAGames: 6, playerBGames: 4 }, { playerAGames: 6, playerBGames: 3 }];
const submit = (actor) => request(matchPath + "/score-reports", { ...actor, method: "POST", body: { sets } });
assert.equal((await submit(a)).status, "awaiting_confirmation");
assert.equal((await submit(b)).status, "confirmed");
const history = await request("/profiles/player/me/rating-history", a);
assert(history.items.some((item) => item.matchId === assigned.currentMatchId && item.ratingBefore !== item.ratingAfter));
await request("/leaderboards/me/visibility", { ...a, method: "PUT", body: { visible: true } });
await request("/leaderboards?" + new URLSearchParams({ city: league.city, state: league.state }), a);
console.log("PASS Gauntlet, match scoring, Elo and leaderboards");

const post = await request("/feed", { ...a, method: "POST", status: 201, body: { text: "Synthetic smoke test", visibility: "community" } });
const postPath = `/feed/posts/${post.id}`;
await request(postPath, b);
await request(postPath + "/comments", { ...b, method: "POST", status: 201, body: { text: "Nice work" } });
const session = await request("/sessions", { ...a, method: "POST", status: 201, body: {
  startsAt: new Date(Date.now() - 7_200_000).toISOString(), endsAt: new Date(Date.now() - 3_600_000).toISOString(),
} });
await request(`/sessions/${session.id}`, a);
await request(`/sessions/${session.id}`, { ...b, status: 404, code: "SESSION_NOT_FOUND" });
const target = { kind: "feed_post", id: post.id };
await request("/safety/reports", { ...b, method: "POST", status: 201, body: { target, reason: "other" } });
const block = await request("/safety/blocks", { ...b, method: "POST", body: target });
await request(postPath, { ...b, status: 404, code: "POST_NOT_FOUND" });
await request(`/safety/blocks/${block.id}`, { ...b, method: "DELETE", status: 204 });
console.log("PASS Feed, session logging and Safety");

await request("/ai-coach/consent", { ...a, method: "PUT", status: 204, body: { policyVersion: "v1", video: true, health: true } });
await request("/ai-coach/clips/uploads", { ...a, method: "POST", status: 403, code: "ENTITLEMENT_REQUIRED",
  body: { sizeBytes: 50, contentType: "video/mp4" } });
await request("/ai-coach/consent", { ...a, method: "DELETE", status: 204 });
console.log("PASS AI Coach consent; BLOCKED clip upload and feedback (ENTITLEMENT_REQUIRED)");

const unmounted = { ...coach, status: 404, code: "NOT_FOUND" };
await request("/coaches/me/classes", unmounted);
await request(`/classes/${clinic.id}/roster`, unmounted);
await request("/classes", { ...unmounted, method: "POST", body: {
  name: "Sandbox Clinic", startsAt: new Date(Date.now() + 86_400_000).toISOString(),
  endsAt: new Date(Date.now() + 90_000_000).toISOString(), timezone: "America/Chicago", currency: "USD",
  priceCents: 0, capacity: 4, venue: { name: "Sandbox Court", address: "1 Test Way", city: "Arlington Heights", state: "IL" },
} });
await request("/coaches/me/connect", unmounted);
await request("/coaches/me/connect/onboarding", { ...unmounted, method: "POST" });
await request("/coaches/me/payouts", unmounted);
console.log("BLOCKED Coach Classes and Stripe Connect (NOT_FOUND)");

await Promise.all([a, b, coach].map((actor) => client.logOut(actor)));
await request("/auth/session", { ...a, status: 401, code: "UNAUTHENTICATED" });
console.log("PASS bearer logout revokes session");
