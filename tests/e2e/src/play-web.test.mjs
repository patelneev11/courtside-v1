// Play web checks against a running web build. Every API call is answered in the browser, so no backend is needed.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { chromium } from "playwright";

const baseUrl = process.env.E2E_WEB_BASE_URL ?? "http://127.0.0.1:3000";
const axePath = process.env.E2E_AXE_PATH;
const shots = process.env.E2E_SCREENSHOT_DIR;

const at = "2024-07-16T14:00:00Z";
const stamps = { createdAt: at, updatedAt: at };
const account = { id: "self", name: "Ace", email: "player@example.test", emailVerified: null, roles: ["player"],
  isMinor: false, image: null, ...stamps };
const league = { id: "league", name: "Summer League", city: "Austin", state: "TX", startsAt: at, endsAt: at, currency: "USD", feeCents: 1000 };
const match = { id: "match", source: "league", playerA: { userId: "self", displayName: "Ace" },
  playerB: { userId: "opponent", displayName: "Sam" }, status: "awaiting_confirmation", scheduledStartsAt: at, scheduledEndsAt: at,
  scheduleProposal: null, result: null,
  scoreReports: [{ reportedByUserId: "opponent", reportedAt: at, sets: [{ playerAGames: 6, playerBGames: 2 }] }] };
const booking = { id: "booking", item: { kind: "court", clubId: "club", slotRef: "slot" }, status: "confirmed",
  startsAt: "2030-05-05T00:00:00Z", endsAt: "2030-05-07T00:00:00Z" };
const run = { id: "run", status: "in_progress", completedMatches: 1, currentMatchId: "match", ...stamps };
const entry = { id: "entry", leagueId: "league", divisionId: null, status: "pending", paymentState: "requires_action",
  pricing: { currency: "USD", totalCents: 1000, subtotalCents: 1000, feeCents: 0 }, retryable: true, failureReason: null,
  paymentAction: { clientSecret: "sandbox_secret" } };
const page_ = (...items) => ({ items, nextCursor: null });
const refusal = (code, status = 403) => ({ status, body: { error: { code } } });

let browser;
before(async () => {
  browser = await chromium.launch();
  if (shots) await mkdir(shots, { recursive: true });
});
after(() => browser?.close());

async function open(scheme, width, routes = {}) {
  const context = await browser.newContext({ colorScheme: scheme, viewport: { width, height: 800 }, baseURL: baseUrl });
  const page = await context.newPage();
  const requests = [];
  const defaults = {
    "GET /me": account, "GET /auth/session": { csrfToken: "csrf" },
    "GET /play": { leagues: "/api/v1/leagues", matches: "/api/v1/matches", gauntletRuns: "/api/v1/gauntlet/runs" },
    "GET /matches": page_(match), "GET /matches/match": match, "GET /leagues": page_(league),
    "GET /leagues/league/divisions": page_({ id: "division", name: "Division A" }), "GET /gauntlet/runs": page_(run),
    "GET /leaderboards/me/visibility": { visible: false }, "GET /clubs": page_({ id: "club", name: "Courtside Club" }),
    "GET /bookings": page_(booking),
    "GET /leaderboards": page_({ rank: 1, displayName: "Ace", courtsideRating: 1542 }),
    "POST /safety/blocks": { id: "block" }, "POST /safety/reports": { id: "report" },
  };
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const name = `${request.method()} ${url.pathname.replace("/api/v1", "")}`;
    requests.push({ name, search: url.search, key: request.headers()["idempotency-key"] });
    const found = routes[name] ?? defaults[name] ?? refusal("NOT_FOUND", 404);
    const value = typeof found === "function" ? found(request) : found;
    await route.fulfill({ status: value.body ? value.status : 200, json: value.body ?? value });
  });
  await page.goto("/play");
  await page.getByRole("heading", { name: "Challenge", exact: true }).waitFor();
  return { page, context, requests };
}

async function audit(page, label) {
  const problems = await page.evaluate(() => {
    const found = [];
    if (document.documentElement.scrollWidth > window.innerWidth) found.push(`overflow ${document.documentElement.scrollWidth}px`);
    for (const element of document.querySelectorAll("button, a[href], input, select, textarea, [role=tab]")) {
      const box = (element.matches("[type=checkbox]") ? element.closest("label") : element).getBoundingClientRect();
      if (!box.width || element.matches(".cs-skip")) continue;
      if (box.width < 43.5 || box.height < 43.5) {
        found.push(`target ${element.textContent || element.getAttribute("type")} ${Math.round(box.width)}x${Math.round(box.height)}`);
      }
    }
    return found;
  });
  if (axePath) {
    await page.addScriptTag({ path: axePath });
    const violations = await page.evaluate(async () => (await window.axe.run(document,
      { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] })).violations.map((v) => `axe ${v.id}: ${v.nodes[0].html}`));
    problems.push(...violations);
  }
  if (shots) await page.screenshot({ path: `${shots}/${label}.png`, fullPage: true });
  assert.deepEqual(problems, [], label);
}

// Keyboard activation, then focus must rest on something other than the document body.
async function press(page, locator) {
  await locator.focus();
  await page.keyboard.press("Enter");
}
async function focusKept(page) {
  await page.waitForTimeout(150);
  assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), "BODY");
}

async function focusOn(page, text) {
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.slice(0, 80)), text);
}

for (const scheme of ["light", "dark"]) {
  for (const width of [320, 1280]) {
    const id = `${scheme}-${width}`;

    test(`${id}: independent score report, block and report-only handoff`, async () => {
      let blocked = false;
      const { page, context, requests } = await open(scheme, width, {
        "GET /matches": () => (blocked ? page_() : page_(match)),
        "POST /safety/blocks": () => { blocked = true; return { id: "block" }; },
      });
      await audit(page, `${id}-hub`);
      await press(page, page.getByRole("button", { name: "Enter score" }));
      await page.getByRole("button", { name: "Submit score" }).waitFor();
      assert.equal(await page.getByRole("button", { name: /Confirm score|Dispute score/ }).count(), 0);
      assert.equal(await page.getByText("6–2").count(), 0);
      await audit(page, `${id}-match`);
      await press(page, page.getByRole("button", { name: "Add set" }));
      await focusKept(page);
      await press(page, page.getByRole("button", { name: "Remove last set" }));
      await focusKept(page);
      await press(page, page.getByRole("button", { name: "Block player" }));
      const dialog = page.getByRole("dialog", { name: "Block this player?" });
      await dialog.waitFor();
      await audit(page, `${id}-block-dialog`);
      await press(page, dialog.getByRole("button", { name: "Block player" }));
      await page.getByRole("heading", { name: "Player blocked" }).waitFor();
      await focusOn(page, "Player blocked");
      assert.equal(await page.getByText("Sam").count(), 0);
      const reads = requests.filter(({ name }) => name === "GET /matches/match").length;
      await press(page, page.getByRole("button", { name: "Report", exact: true }));
      await focusKept(page);
      assert.equal(await page.evaluate(() => document.activeElement.tagName), "SELECT");
      await page.getByLabel("Reason").selectOption("unsafe_conduct");
      await audit(page, `${id}-report`);
      await press(page, page.getByRole("button", { name: "Send report" }));
      await page.getByText("Report sent.").waitFor();
      await focusKept(page);
      assert.equal(requests.filter(({ name }) => name === "GET /matches/match").length, reads);
      assert.ok(requests.find(({ name }) => name === "POST /safety/reports").key);
      await context.close();
    });

    test(`${id}: replayed join reads the enrollment; entitlement refusal claims no plan lock`, async () => {
      let joins = 0;
      const { page, context, requests } = await open(scheme, width, {
        "POST /leagues/league/enrollments": () => (++joins === 1 ? refusal("UNKNOWN", 503) : entry),
        "GET /leagues/league/enrollments/entry": { ...entry, status: "confirmed", paymentState: "succeeded", paymentAction: null },
      });
      await press(page, page.getByRole("button", { name: "View Summer League" }));
      await press(page, page.getByRole("button", { name: "Join league" }));
      await page.getByText("We couldn’t confirm your entry. Try again.").waitFor();
      await focusKept(page);
      await press(page, page.getByRole("button", { name: "Join league" }));
      await page.getByText("You’re in Summer League.").waitFor();
      await focusKept(page);
      const posts = requests.filter(({ name }) => name === "POST /leagues/league/enrollments");
      assert.equal(posts[0].key, posts[1].key);
      assert.equal(await page.getByRole("button", { name: /^Pay/ }).count(), 0);
      await audit(page, `${id}-league`);
      await context.close();

      const locked = await open(scheme, width, { "POST /leagues/league/enrollments": refusal("ENTITLEMENT_REQUIRED") });
      await press(locked.page, locked.page.getByRole("button", { name: "View Summer League" }));
      await press(locked.page, locked.page.getByRole("button", { name: "Join league" }));
      await locked.page.getByText("League entry is unavailable.").waitFor();
      await focusKept(locked.page);
      assert.equal(await locked.page.getByRole("link", { name: "View current plan" }).count(), 0);
      assert.equal(await locked.page.getByText(/current plan/i).count(), 0);
      assert.equal(await locked.page.getByRole("button", { name: "Join league" }).count(), 1);
      await locked.context.close();
    });

    test(`${id}: proposer replaces a proposal with a court booking; failed eligibility hides opt-in`, async () => {
      const open_ = { ...match, status: "unscheduled", scheduledStartsAt: null, scheduledEndsAt: null, scoreReports: [],
        scheduleProposal: { id: "proposal", proposedByUserId: "self", startsAt: at, endsAt: at } };
      let sent;
      const { page, context } = await open(scheme, width, {
        "GET /matches": page_(open_), "GET /matches/match": open_,
        "POST /matches/match/schedule": (request) => { sent = request.postDataJSON(); return open_; },
      });
      await press(page, page.getByRole("button", { name: "View match" }));
      await press(page, page.getByRole("button", { name: "Propose another time" }));
      await page.getByLabel("Court booking (optional)").selectOption("booking");
      await focusKept(page);
      await page.getByLabel("Start date and time").fill("2030-05-06T10:00");
      await page.getByLabel("End date and time").fill("2030-05-06T11:00");
      await audit(page, `${id}-schedule`);
      await press(page, page.getByRole("button", { name: "Send proposal" }));
      await page.getByText("Proposal sent. Waiting for your opponent.").waitFor();
      await focusKept(page);
      assert.equal(sent.bookingId, "booking");
      await context.close();

      const failed = await open(scheme, width, { "GET /matches": refusal("UNKNOWN", 503) });
      await press(failed.page, failed.page.getByRole("tab", { name: "Leaderboards" }));
      await failed.page.getByText("We couldn’t check your eligibility.").waitFor();
      assert.equal(await failed.page.getByRole("checkbox").count(), 0);
      await audit(failed.page, `${id}-eligibility`);
      await failed.context.close();
    });

    test(`${id}: Gauntlet safety actions, Court leaderboard and unscreened restriction`, async () => {
      const { page, context, requests } = await open(scheme, width);
      await press(page, page.getByRole("tab", { name: "Gauntlet" }));
      await page.getByRole("button", { name: "Block player" }).waitFor();
      await audit(page, `${id}-gauntlet`);
      await press(page, page.getByRole("tab", { name: "Leaderboards" }));
      await press(page, page.getByRole("tab", { name: "Court" }));
      await page.getByRole("combobox", { name: "Club" }).selectOption("club");
      await page.getByRole("textbox", { name: "Court name" }).fill("Court 2");
      await press(page, page.getByRole("button", { name: "View court rankings" }));
      await page.getByRole("table").waitFor();
      assert.equal(requests.find(({ name }) => name === "GET /leaderboards").search, "?clubId=club&courtName=Court+2");
      await audit(page, `${id}-court`);
      await context.close();

      const unscreened = await open(scheme, width, {
        "GET /matches": refusal("AGE_INELIGIBLE"), "GET /gauntlet/runs": refusal("AGE_INELIGIBLE"),
      });
      await unscreened.page.getByText(/Competition isn’t available for this account/).waitFor();
      assert.equal(await unscreened.page.getByText("Your next match").count(), 0);
      await press(unscreened.page, unscreened.page.getByRole("tab", { name: "Leaderboards" }));
      await unscreened.page.getByText("Your activity is private.").waitFor();
      assert.equal(await unscreened.page.getByRole("checkbox").count(), 0);
      await audit(unscreened.page, `${id}-unscreened`);
      await unscreened.context.close();
    });
  }
}
