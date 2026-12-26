import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { webcrypto } from "node:crypto";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Page from "@/app/(app)/play/page";
import { AppShell } from "@/components/AppShell";
import { Play } from "@/components/Play";
import { PlayerCard } from "@/components/ProfileCards";
import type { Account, GauntletRun, League, LeagueEnrollment, PlayerProfile, SinglesMatch } from "@/lib/api";

vi.mock("next/navigation", () => ({ usePathname: () => "/play", useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@/components/StripeCheckout", () => ({
  StripeCheckout: ({ returnTo, total, onStart, onSettled }: {
    returnTo: string; total: string; onStart: () => boolean; onSettled: (uncertain: boolean) => void;
  }) => <button type="button" data-return-to={returnTo} onClick={() => { if (onStart()) onSettled(false); }}>Pay {total}</button>,
}));

const startsAt = "2024-07-16T14:00:00Z";
const endsAt = "2024-07-16T15:00:00Z";
const timestamps = { createdAt: startsAt, updatedAt: startsAt };
const account: Account = { id: "self", name: "Ace", email: "player@example.test", emailVerified: null, roles: ["player"],
  isMinor: false, image: null, ...timestamps };
const league: League = { id: "league", name: "Summer League", city: "Austin", state: "TX", startsAt, endsAt, currency: "USD", feeCents: 0 };
const confirmedEntry: LeagueEnrollment = { id: "entry", leagueId: league.id, divisionId: "division", status: "confirmed",
  pricing: { currency: "USD", totalCents: 0, subtotalCents: 0, feeCents: 0 },
  paymentState: "not_required", paymentAction: null, retryable: false, failureReason: null };
const fixture: SinglesMatch = { id: "match", source: "league", playerA: { userId: account.id, displayName: "Ace" },
  playerB: { userId: "opponent", displayName: "Sam" }, status: "unscheduled", scheduledStartsAt: null, scheduledEndsAt: null,
  scheduleProposal: null, scoreReports: [], result: null };
const scheduled: SinglesMatch = { ...fixture, status: "scheduled", scheduledStartsAt: startsAt, scheduledEndsAt: endsAt };
const sets = [{ playerAGames: 6, playerBGames: 2 }];
const waiting: SinglesMatch = { ...scheduled, status: "awaiting_confirmation", scoreReports: [{ reportedByUserId: "opponent", reportedAt: endsAt, sets }] };
const confirmed: SinglesMatch = { ...waiting, status: "confirmed",
  result: { winnerUserId: account.id, resolution: "dual_confirmation", resolvedAt: endsAt, sets } };
const run: GauntletRun = { id: "run", status: "matching", completedMatches: 0, currentMatchId: null, ...timestamps };
const profile: PlayerProfile = { userId: account.id, displayName: "Ace", selfReportedUtr: null, selfReportedNtrp: null,
  dominantHand: null, backhandStyle: null, preferredSurface: null, homeCity: null, homeState: null, homeZip: null, homeRadiusMiles: null,
  courtsideRating: 1500.28, ratingConfidence: "provisional", subscriptionTier: "qualis", ...timestamps };

const page = <T,>(...items: T[]) => ({ items, nextCursor: null });
const fail = (code: string, status: number) => Response.json({ error: { code } }, { status });
type Routes = Record<string, (url: URL, init?: RequestInit) => unknown>;
function backend(routes: Routes = {}, viewer = account) {
  const defaults: Routes = {
    "/me": () => viewer, "/auth/session": () => ({ csrfToken: "play-csrf" }),
    "/play": () => ({ leagues: "/api/v1/leagues", matches: "/api/v1/matches", gauntletRuns: "/api/v1/gauntlet/runs" }),
    "/matches": () => page(), "/leagues": () => page(league), "/leagues/league/divisions": () => page({ id: "division", name: "Division A" }),
    "/gauntlet/runs": () => page(), "/leaderboards/me/visibility": () => ({ visible: false }),
  };
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    const url = new URL(path, "https://courtside.example");
    const endpoint = url.pathname.replace("/api/v1", "");
    const handler = routes[`${init?.method ?? "GET"} ${endpoint}`] ?? routes[endpoint] ?? defaults[endpoint];
    const payload = handler ? await handler(url, init) : fail("NOT_FOUND", 404);
    return payload instanceof Response ? payload : Response.json(payload);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  Object.assign(HTMLDialogElement.prototype, {
    close(this: HTMLDialogElement) { this.removeAttribute("open"); },
    showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); },
  });
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

function openPlay() {
  render(<AppShell><Play /></AppShell>);
}

async function selectLeague() {
  await userEvent.click(await screen.findByRole("button", { name: "View Summer League" }));
}

async function openMatch(match: SinglesMatch, routes: Routes = {}) {
  const fetch = backend({ "/matches": () => page(match), "/matches/match": () => match, ...routes });
  openPlay();
  await userEvent.click(await screen.findByRole("button", { name: /Propose a time|Review score|View match/ }));
  await screen.findByRole("heading", { name: "Schedule match" });
  return fetch;
}

it("links Play alongside Feed and AI Coach and opens the real Play page", async () => {
  backend();
  render(<AppShell>{await Page({ searchParams: Promise.resolve({}) })}</AppShell>);
  const nav = await screen.findByRole("navigation", { name: "Main navigation" });
  expect(within(nav).getByRole("link", { name: "Play" }).getAttribute("aria-current")).toBe("page");
  expect(within(nav).getByRole("link", { name: "AI Coach" }).getAttribute("href")).toBe("/ai-coach");
  expect(within(nav).getByRole("link", { name: "Feed" }).getAttribute("href")).toBe("/feed");
  expect(await screen.findByText("No matches yet.")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Find a league" }));
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Leagues" }));
  await userEvent.keyboard("{ArrowRight}");
  expect(screen.getByRole("tab", { name: "Gauntlet" }).getAttribute("aria-selected")).toBe("true");
});

it("keeps tabs visible during loading and can recover a failed Play request", async () => {
  let finish!: (response: Response) => void;
  const overview = vi.fn().mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }))
    .mockReturnValue({ leagues: "/api/v1/leagues", matches: "/api/v1/matches", gauntletRuns: "/api/v1/gauntlet/runs" });
  backend({ "/play": overview });
  openPlay();
  await screen.findByText("Loading your matches…");
  await waitFor(() => expect(overview).toHaveBeenCalledOnce());
  expect(document.querySelector(".cs-play-skeleton")?.getAttribute("aria-hidden")).toBe("true");
  expect(screen.getByRole("tab", { name: "Leaderboards" })).toBeTruthy();
  await act(async () => finish(fail("UNKNOWN", 503)));
  await screen.findByText("We couldn’t load your matches.");
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("No matches yet.");
});

it("opens other assigned fixtures even when the next match is awaiting confirmation", async () => {
  const other = { ...fixture, id: "second", playerB: { userId: "riley", displayName: "Riley" } };
  const past = { ...confirmed, id: "third" };
  const read = vi.fn(() => other);
  backend({ "/matches": () => page(waiting, other, past), "/matches/second": read });
  openPlay();
  const next = within(await screen.findByRole("complementary", { name: "Your next action" }));
  expect(await next.findByRole("button", { name: "Review score" })).toBeTruthy();
  const assigned = within(screen.getByRole("region", { name: "Other assigned matches" }));
  expect(assigned.getByRole("button", { name: "View match" })).toBeTruthy();
  await userEvent.click(assigned.getByRole("button", { name: "Propose a time" }));
  await screen.findByRole("form", { name: "Propose a time" });
  expect(read).toHaveBeenCalledOnce();
});

it("browses with city/state filters, joins a free league, and shows server standings for its assigned division", async () => {
  const browse = vi.fn((url: URL) => url.searchParams.has("city") ? page() : page(league));
  backend({ "/leagues": browse, "POST /leagues/league/enrollments": () => confirmedEntry,
    "/leagues/league/divisions/division/standings": () => page({ rank: 4, displayName: "Sam", wins: 3, losses: 2 }) });
  openPlay();
  await screen.findByRole("button", { name: "View Summer League" });
  await userEvent.type(screen.getByLabelText("City"), "Dallas");
  await userEvent.type(screen.getByLabelText("State"), "TX");
  await userEvent.click(screen.getByRole("button", { name: "Search leagues" }));
  await screen.findByText("No leagues match these filters.");
  expect(browse.mock.lastCall?.[0].search).toBe("?city=Dallas&state=TX");
  await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  await selectLeague();
  expect(screen.getByText("Your Courtside rating helps place you in a division.")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Standings" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Join league" }));
  await screen.findByText("You’re in Summer League.");
  const standings = await screen.findByRole("table", { name: "Division standings" });
  expect(within(standings).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["Rank4", "PlayerSam", "Wins3", "Losses2"]);
});

it("opens division standings without a stored enrollment and respects the server’s access decision", async () => {
  const read = vi.fn(() => page({ rank: 1, displayName: "Sam", wins: 3, losses: 0 }));
  const fetch = backend({
    "/leagues/league/divisions": () => page({ id: "division", name: "Division A" }, { id: "other", name: "Division B" }),
    "/leagues/league/divisions/division/standings": read,
    "/leagues/league/divisions/other/standings": () => fail("FORBIDDEN", 403),
  });
  openPlay();
  await selectLeague();
  await userEvent.click(await screen.findByRole("button", { name: "View standings for Division A" }));
  expect(within(await screen.findByRole("table", { name: "Division standings" })).getByText("Sam")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "View standings for Division B" }));
  await screen.findByText("Standings are only available to eligible division members.");
  expect(screen.queryByRole("table", { name: "Division standings" })).toBeNull();
  expect(read).toHaveBeenCalledOnce();
  expect(fetch.mock.calls.some(([url]) => url.includes("/enrollments"))).toBe(false);
});

it("reloads previously denied standings when enrollment in that division is confirmed", async () => {
  let enrolled = false;
  const read = vi.fn(() => enrolled ? page({ rank: 1, displayName: "Sam", wins: 3, losses: 0 }) : fail("FORBIDDEN", 403));
  backend({
    "POST /leagues/league/enrollments": () => { enrolled = true; return confirmedEntry; },
    "/leagues/league/divisions/division/standings": read,
  });
  openPlay();
  await selectLeague();
  await userEvent.click(await screen.findByRole("button", { name: "View standings for Division A" }));
  await screen.findByText("Standings are only available to eligible division members.");
  expect(read).toHaveBeenCalledOnce();
  await userEvent.click(screen.getByRole("button", { name: "Join league" }));
  expect(within(await screen.findByRole("table", { name: "Division standings" })).getByText("Sam")).toBeTruthy();
  expect(screen.queryByText("Standings are only available to eligible division members.")).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
});

it("reviews the quoted league fee, then waits for server confirmation without offering another payment", async () => {
  const payment = { ...confirmedEntry, status: "pending", paymentState: "requires_action", paymentAction: { clientSecret: "test-client-secret" },
    pricing: { currency: "USD", totalCents: 2400, subtotalCents: 2200, feeCents: 200 } };
  const read = vi.fn().mockReturnValueOnce(payment).mockReturnValue({ ...payment, status: "confirmed" });
  const create = vi.fn(() => payment);
  backend({ "/leagues": () => page({ ...league, feeCents: 2200 }),
    "POST /leagues/league/enrollments": create, "/leagues/league/enrollments/entry": read,
    "/leagues/league/divisions/division/standings": () => page() });
  openPlay();
  await selectLeague();
  await userEvent.click(screen.getByRole("button", { name: "Join league" }));
  const pay = await screen.findByRole("button", { name: "Pay $24.00" });
  expect(pay.getAttribute("data-return-to")).toBe("/play?league=league");
  await userEvent.click(pay);
  await screen.findByRole("heading", { name: "Confirming your entry" });
  await userEvent.click(screen.getByRole("button", { name: "Check status" }));
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  expect(screen.queryByRole("button", { name: /^Pay/ })).toBeNull();
  await userEvent.click(await screen.findByRole("button", { name: "Back to leagues" }));
  await selectLeague();
  await screen.findByText("You’re in Summer League.");
  await screen.findByText("No results yet.");
  expect(create).toHaveBeenCalledOnce();
});

it("unlocks checkout after a declined league payment only when status confirms it can be retried", async () => {
  const pending = { ...confirmedEntry, status: "pending", paymentState: "requires_action",
    paymentAction: { clientSecret: "test-client-secret" },
    pricing: { currency: "USD", totalCents: 2400, subtotalCents: 2200, feeCents: 200 } };
  const read = vi.fn().mockReturnValue({ ...pending, retryable: true, failureReason: "payment_declined" });
  backend({ "POST /leagues/league/enrollments": () => pending, "/leagues/league/enrollments/entry": read });
  openPlay();
  await selectLeague();
  await userEvent.click(screen.getByRole("button", { name: "Join league" }));
  await userEvent.click(await screen.findByRole("button", { name: "Pay $24.00" }));
  await screen.findByRole("heading", { name: "Confirming your entry" });
  expect(screen.queryByRole("button", { name: "Pay $24.00" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Check status" }));
  await screen.findByText("Your card was declined. Try another card.");
  await userEvent.click(screen.getByRole("button", { name: "Pay $24.00" }));
  await screen.findByRole("heading", { name: "Confirming your entry" });
  expect(read).toHaveBeenCalledOnce();
});

it.each([true, false])("only starts a fresh enrollment after a failed entry when retryable is %s", async (retryable) => {
  const pending = { ...confirmedEntry, status: "pending", paymentState: "processing" };
  const create = vi.fn<Routes[string]>().mockReturnValueOnce(pending)
    .mockReturnValue({ ...confirmedEntry, id: "replacement" });
  backend({
    "POST /leagues/league/enrollments": create,
    "/leagues/league/enrollments/entry": () => ({ ...pending, status: "failed", paymentState: "failed", retryable }),
  });
  openPlay();
  await selectLeague();
  await userEvent.click(screen.getByRole("button", { name: "Join league" }));
  await userEvent.click(await screen.findByRole("button", { name: "Check status" }));
  await screen.findByText("Entry failed.");
  if (!retryable) {
    expect(screen.queryByRole("button", { name: "Join league" })).toBeNull();
    expect(create).toHaveBeenCalledOnce();
    return;
  }
  await userEvent.click(screen.getByRole("button", { name: "Join league" }));
  await screen.findByText("You’re in Summer League.");
  expect(screen.queryByText("Entry failed.")).toBeNull();
  const keys = create.mock.calls.map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"));
  expect(keys).toHaveLength(2);
  expect(keys.every(Boolean)).toBe(true);
  expect(keys[0]).not.toBe(keys[1]);
  expect(sessionStorage.getItem("courtside:league:self:league")).toBe("replacement");
});

it.each([
  ["LEAGUE_ENROLLMENT_UNAVAILABLE", 409, "This league is full."],
  ["ENTITLEMENT_REQUIRED", 403, "Your current plan doesn’t include entry to this league."],
  ["AGE_INELIGIBLE", 403, "This account isn’t eligible to join this league."],
])("presents the league refusal %s without starting payment", async (code, status, message) => {
  backend({ "POST /leagues/league/enrollments": () => fail(code, status) });
  openPlay();
  await selectLeague();
  await userEvent.click(screen.getByRole("button", { name: "Join league" }));
  await screen.findByText(message);
  expect(screen.queryByRole("button", { name: /^Pay/ })).toBeNull();
  expect(!!screen.queryByRole("link", { name: "View current plan" })).toBe(code === "ENTITLEMENT_REQUIRED");
});

it("sends a scheduling proposal without booking a court or marking the match scheduled", async () => {
  const post = vi.fn((_: URL, init?: RequestInit) => ({
    ...fixture, scheduleProposal: { ...JSON.parse(String(init?.body)), id: "p", proposedByUserId: account.id },
  }));
  await openMatch(fixture, { "POST /matches/match/schedule": post });
  fireEvent.change(screen.getByLabelText("Start date and time"), { target: { value: "2030-05-05T10:00" } });
  fireEvent.change(screen.getByLabelText("End date and time"), { target: { value: "2030-05-05T11:00" } });
  expect(screen.getByRole("link", { name: "Book a court" }).getAttribute("href")).toBe("/book");
  await userEvent.click(screen.getByRole("button", { name: "Send proposal" }));
  await screen.findByText("Proposal sent. Waiting for your opponent.");
  expect(screen.queryByText("Scheduled")).toBeNull();
  expect(JSON.parse(String(post.mock.lastCall?.[1]?.body))).toEqual({
    startsAt: new Date("2030-05-05T10:00").toISOString(), endsAt: new Date("2030-05-05T11:00").toISOString(),
  });
});

it("accepts only the other participant’s pending proposal and renders the accepted time", async () => {
  const accept = vi.fn<Routes[string]>(() => scheduled);
  await openMatch({ ...fixture, scheduleProposal: { id: "proposal", proposedByUserId: "opponent", startsAt, endsAt } },
    { "POST /matches/match/schedule/accept": accept });
  await userEvent.click(screen.getByRole("button", { name: "Accept time" }));
  await screen.findByText(/Agreed time:/);
  expect(screen.getByText("Scheduled")).toBeTruthy();
  expect(JSON.parse(String(accept.mock.lastCall?.[1]?.body))).toEqual({ proposalId: "proposal" });
});

async function enterScore(a: string, b: string) {
  const playerA = screen.getByRole("spinbutton", { name: "Ace · Set 1" });
  const playerB = screen.getByRole("spinbutton", { name: "Sam · Set 1" });
  await userEvent.clear(playerA);
  await userEvent.type(playerA, a);
  await userEvent.clear(playerB);
  await userEvent.type(playerB, b);
}

it("submits player-ordered sets and waits without allowing the same player to confirm", async () => {
  const submit = vi.fn<Routes[string]>(() => ({
    ...waiting, scoreReports: [{ reportedByUserId: account.id, reportedAt: endsAt, sets }],
  }));
  await openMatch(scheduled, { "POST /matches/match/score-reports": submit });
  await enterScore("6", "2");
  expect(screen.getByText("Score summary: Set 1: 6–2")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Submit score" }));
  await screen.findByText("Your submitted score: Set 1: 6–2");
  expect(screen.queryByRole("button", { name: "Confirm score" })).toBeNull();
  expect(JSON.parse(String(submit.mock.lastCall?.[1]?.body))).toEqual({ sets });
});

it("confirms the other player’s exact score from a dialog and renders dual confirmation", async () => {
  const submit = vi.fn<Routes[string]>(() => confirmed);
  await openMatch(waiting, { "POST /matches/match/score-reports": submit });
  await userEvent.click(screen.getByRole("button", { name: "Confirm score" }));
  const dialog = within(screen.getByRole("dialog", { name: "Confirm this score?" }));
  expect(dialog.getByText("Ace – Sam: Set 1: 6–2")).toBeTruthy();
  await userEvent.click(dialog.getByRole("button", { name: "Confirm score" }));
  await screen.findByText("Score confirmed by both players.");
  expect(JSON.parse(String(submit.mock.lastCall?.[1]?.body))).toEqual({ sets });
});

it("rejects an equal dispute and sends different sets through the score-report endpoint", async () => {
  const submit = vi.fn<Routes[string]>(() => ({ ...waiting, status: "disputed" }));
  await openMatch(waiting, { "POST /matches/match/score-reports": submit });
  await userEvent.click(screen.getByRole("button", { name: "Dispute score" }));
  await enterScore("6", "2");
  await userEvent.click(screen.getByRole("button", { name: "Submit different score" }));
  await screen.findByText("Enter a different score to dispute the result.");
  expect(submit).not.toHaveBeenCalled();
  await enterScore("3", "6");
  await userEvent.click(screen.getByRole("button", { name: "Submit different score" }));
  await screen.findByText("Score disputed. This result doesn’t count while it’s in review.");
  expect(JSON.parse(String(submit.mock.lastCall?.[1]?.body))).toEqual({ sets: [{ playerAGames: 3, playerBGames: 6 }] });
  expect(screen.queryByRole("button", { name: "Confirm score" })).toBeNull();
});

it.each([
  ["authorized_review", "Verified after review"], ["forfeit", "Resolved by forfeit."],
] as const)("renders a terminal %s result without score actions", async (resolution, message) => {
  await openMatch(waiting, { "/matches/match": () => ({ ...confirmed,
    status: resolution === "forfeit" ? "forfeited" : "confirmed",
    result: { ...confirmed.result, resolution, sets: resolution === "forfeit" ? [] : sets },
  }) });
  expect(screen.getAllByText(message).length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: "Confirm score" })).toBeNull();
  expect(screen.queryByText("Score confirmed by both players.")).toBeNull();
});

it("shows the participant identified by the server as the forfeit winner", async () => {
  await openMatch(waiting, { "/matches/match": () => ({ ...confirmed, status: "forfeited",
    result: { ...confirmed.result, resolution: "forfeit", winnerUserId: fixture.playerB.userId, sets: [] },
  }) });
  await screen.findByText("Winner: Sam");
  expect(screen.queryByText("Winner: Ace")).toBeNull();
});

it("refreshes a changed match instead of leaving a stale score confirmation available", async () => {
  const detail = vi.fn().mockReturnValueOnce(waiting).mockReturnValue({ ...waiting, status: "disputed" });
  await openMatch(waiting, { "/matches/match": detail,
    "POST /matches/match/score-reports": () => fail("MATCH_STATE_CONFLICT", 409) });
  await userEvent.click(screen.getByRole("button", { name: "Confirm score" }));
  const dialog = within(screen.getByRole("dialog", { name: "Confirm this score?" }));
  await userEvent.click(dialog.getByRole("button", { name: "Confirm score" }));
  await screen.findByText("Score disputed. This result doesn’t count while it’s in review.");
  expect(detail).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", { name: "Confirm score" })).toBeNull();
});

it("starts and cancels an unmatched Gauntlet run, keeping it in past runs", async () => {
  const cancel = vi.fn(() => ({ ...run, status: "cancelled" }));
  backend({ "POST /gauntlet/runs": () => run, "POST /gauntlet/runs/run/cancel": cancel });
  openPlay();
  await userEvent.click(await screen.findByRole("tab", { name: "Gauntlet" }));
  await screen.findByText("No challenges available.");
  await userEvent.click(screen.getByRole("button", { name: "Start a run" }));
  await screen.findByRole("heading", { name: "Active runs" });
  await userEvent.click(screen.getByRole("button", { name: "Cancel run" }));
  await screen.findByRole("heading", { name: "Past runs" });
  expect(screen.getByText("Cancelled")).toBeTruthy();
  expect(cancel).toHaveBeenCalledOnce();
});

it("refreshes Gauntlet progression from the run and opens the assigned match without offering cancellation", async () => {
  backend({ "/gauntlet/runs": () => page(run),
    "/gauntlet/runs/run": () => ({ ...run, status: "in_progress", completedMatches: 2, currentMatchId: fixture.id }),
    "/matches/match": () => ({ ...fixture, source: "gauntlet" }) });
  openPlay();
  await userEvent.click(await screen.findByRole("tab", { name: "Gauntlet" }));
  await userEvent.click(await screen.findByRole("button", { name: "Check status" }));
  await screen.findByText("Completed matches: 2");
  expect(screen.queryByRole("button", { name: "Cancel run" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "View match" }));
  await screen.findByText("Gauntlet match · Sam");
  await userEvent.click(screen.getByRole("button", { name: "Back to Play" }));
  expect(screen.getByRole("tab", { name: "Gauntlet" }).getAttribute("aria-selected")).toBe("true");
});

it("loads private rating history only when expanded and renders dates, rating, and delta", async () => {
  const read = vi.fn(() => ({ courtsideRating: 1513.29, ratingConfidence: "provisional",
    ...page({ matchId: "match", algorithmVersion: "v1", appliedAt: "2024-07-16T14:00:00Z", ratingBefore: 1500.28,
      ratingAfter: 1513.29, ratedMatches: 1, confidence: "provisional" }) }));
  backend({ "/profiles/player/me": () => profile, "/profiles/player/me/rating-history": read });
  render(<PlayerCard />);
  await screen.findByText("Provisional");
  expect(read).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText("View rating history"));
  const list = await screen.findByRole("list", { name: "Rating history" });
  expect(within(list).getByText(/July 16, 2024/)).toBeTruthy();
  expect(within(list).getByText("1513")).toBeTruthy();
  expect(within(list).getByText("+13")).toBeTruthy();
  expect(within(list).getByText("Provisional")).toBeTruthy();
});

it("retries a rating history read and shows a distinct empty state", async () => {
  const history = vi.fn().mockReturnValueOnce(fail("UNKNOWN", 503)).mockReturnValue(page());
  backend({ "/profiles/player/me": () => profile, "/profiles/player/me/rating-history": history });
  render(<PlayerCard />);
  await userEvent.click(await screen.findByText("View rating history"));
  await screen.findByText("We couldn’t load your rating history.");
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("No rated matches yet.");
});

it("uses authorized leaderboard rows for City and Club without guessing a viewer label", async () => {
  const rankings = vi.fn<Routes[string]>(() => page({ rank: 7, displayName: "Ace", courtsideRating: 1542.5 }));
  const save = vi.fn((_url: URL, init?: RequestInit) => JSON.parse(String(init?.body)));
  backend({ "/leaderboards": rankings, "PUT /leaderboards/me/visibility": save,
    "/clubs": () => page({ id: "club", name: "Courtside Club" }) });
  openPlay();
  await userEvent.click(await screen.findByRole("tab", { name: "Leaderboards" }));
  const toggle = await screen.findByRole<HTMLInputElement>("checkbox", { name: "Show me on eligible leaderboards" });
  await userEvent.click(toggle);
  await screen.findByText("You’re visible on eligible leaderboards.");
  expect(toggle.checked).toBe(true);
  await userEvent.type(screen.getByRole("textbox", { name: "City" }), "Austin");
  await userEvent.type(screen.getByRole("textbox", { name: "State" }), "TX");
  await userEvent.click(screen.getByRole("button", { name: "View city rankings" }));
  const table = await screen.findByRole("table", { name: "Austin, TX leaderboard" });
  expect(within(table).getByText("Ace")).toBeTruthy();
  expect(within(table).queryByText("You")).toBeNull();
  await userEvent.click(screen.getByRole("tab", { name: "Club" }));
  await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Club" }), "club");
  await screen.findByRole("table", { name: "Courtside Club leaderboard" });
  expect(rankings.mock.calls.map(([url]) => url.search)).toEqual(["?city=Austin&state=TX", "?clubId=club"]);
});

it("omits opt-in and never reads private visibility or matches for a minor", async () => {
  const fetch = backend({}, { ...account, isMinor: true });
  openPlay();
  await userEvent.click(await screen.findByRole("tab", { name: "Leaderboards" }));
  await screen.findByText("Your activity is private.");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(fetch.mock.calls.some(([path]) => path.endsWith("/leaderboards/me/visibility") || path.endsWith("/matches"))).toBe(false);
});

it("handles a server age refusal for a non-minor account without offering an upgrade", async () => {
  backend({ "PUT /leaderboards/me/visibility": () => fail("AGE_INELIGIBLE", 403) });
  openPlay();
  await userEvent.click(await screen.findByRole("tab", { name: "Leaderboards" }));
  await userEvent.click(await screen.findByRole("checkbox", { name: "Show me on eligible leaderboards" }));
  await screen.findByText("This account isn’t eligible to appear on leaderboards.");
  expect(screen.getByText("Your activity is private.")).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("link", { name: "View current plan" })).toBeNull();
});
