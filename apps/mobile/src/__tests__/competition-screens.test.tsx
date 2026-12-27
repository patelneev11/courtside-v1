import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@courtside/ui/native";
import { BackHandler, Platform } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GauntletRun, LeagueEnrollment as Enrollment, SinglesMatch } from "../api/play";
import { BlockedPlayers } from "../screens/BlockedPlayers";
import { LeagueEnrollment } from "../screens/LeagueEnrollment";
import { MatchScreen } from "../screens/MatchScreen";
import { PlayScreen } from "../screens/PlayScreen";
import { RatingHistory } from "../screens/RatingHistory";
import { account, apiError } from "./auth-fixtures";

vi.mock("react-native", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-native")>(),
  findNodeHandle: () => null,
}));
vi.mock("expo-secure-store", () => ({ getItemAsync: async () => null }));
vi.mock("../screens/SandboxPayment", () => ({
  SandboxPayment: ({ onComplete }: { onComplete: () => Promise<void> }) =>
    <button onClick={() => { void onComplete(); }}>Complete sandbox payment</button>,
}));

const time = "2025-01-01T12:00:00Z";
const player = { ...account, roles: ["player"] as const };
const match: SinglesMatch = {
  id: "m1", source: "league", playerA: { userId: account.id, displayName: "Player one" },
  playerB: { userId: "p2", displayName: "Player two" }, status: "unscheduled",
  scheduledStartsAt: null, scheduledEndsAt: null, scheduleProposal: null, scoreReports: [], result: null,
};
const enrollment: Enrollment = {
  id: "e1", leagueId: "l1", divisionId: null, status: "pending",
  pricing: { currency: "USD", subtotalCents: 2000, feeCents: 0, totalCents: 2000 },
  paymentState: "requires_action", failureReason: null, retryable: true, paymentAction: { clientSecret: "fixture" },
};
const run: GauntletRun = { id: "g1", status: "matching", currentMatchId: null, completedMatches: 0, createdAt: time, updatedAt: time };
const league = { id: "l1", name: "Spring league", city: "Boston", state: "MA", startsAt: time, endsAt: time, feeCents: 5000, currency: "USD" };
const page = (items: unknown[] = [], nextCursor: string | null = null) => Response.json({ items, nextCursor });
const overview = () => Response.json({ leagues: "/api/v1/leagues", matches: "/api/v1/matches", gauntletRuns: "/api/v1/gauntlet/runs" });
const fetchMock = vi.fn<typeof fetch>();
const requested = () => fetchMock.mock.calls.map(([url, options]) => [String(url).split("/api/v1")[1], options] as const);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => fireEvent.click(button(name));
const waitPress = async (name: string | RegExp) => fireEvent.click(await screen.findByRole("button", { name }));
const fill = (name: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const noop = () => undefined;

function routes(handler: (path: string, method: string) => Response | Promise<Response>) {
  fetchMock.mockImplementation((input, options) =>
    Promise.resolve(handler(String(input).split("/api/v1")[1], options?.method ?? "GET")));
}

function play(isMinor = false) {
  return render(<ThemeProvider mode="light">
    <PlayScreen account={{ ...player, roles: [...player.roles], isMinor }} token="token" active safetyRevision={0} onBlocked={noop} />
  </ThemeProvider>);
}

function detail() {
  return render(<ThemeProvider mode="dark">
    <MatchScreen token="token" userId={account.id} id="m1" onBack={noop} onChange={noop} onBlocked={noop} onRestricted={noop} />
  </ThemeProvider>);
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); fetchMock.mockReset(); });

it("retries only the failed overview read and keeps matches independently available", async () => {
  let attempts = 0;
  routes((path) => path === "/play" ? (++attempts === 1 ? apiError("UNAVAILABLE", 503) : overview()) : page());
  play();
  expect(await screen.findByText("We couldn't load Play.")).toBeTruthy();
  await screen.findByText("No matches yet.");
  press("Try again");
  await waitFor(() => expect(screen.queryByText("We couldn't load Play.")).toBeNull());
  expect(requested().filter(([path]) => path.startsWith("/matches"))).toHaveLength(1);
});

it("does not show the empty state when the only match is confirmed", async () => {
  routes((path) => path === "/play" ? overview() : page([{ ...match, status: "confirmed" }]));
  play();
  await waitPress("Matches");
  expect(await screen.findByText("Confirmed")).toBeTruthy();
  expect(screen.queryByText("No matches yet.")).toBeNull();
  press("Back to Play");
  expect(screen.queryByText("No matches yet.")).toBeNull();
  expect(screen.queryByText("Next assigned match")).toBeNull();
});

it.each(["scheduled", "unscheduled"] as const)("shows a %s fixture before older disputed or unconfirmed scores", async (status) => {
  routes((path) => path === "/play" ? overview() : page([
    { ...match, status: "disputed", scheduledStartsAt: time },
    { ...match, id: "m2", status: "awaiting_confirmation", scheduledStartsAt: time },
    { ...match, id: "m3", status, scheduledStartsAt: status === "scheduled" ? "2099-01-01T12:00:00Z" : null,
      playerB: { userId: "p3", displayName: "Upcoming opponent" } },
  ]));
  play();
  expect(await screen.findByRole("button", { name: "View match with Upcoming opponent" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "View match with Player two" })).toBeNull();
});

it.each([true, false])("keeps discovery and league filters without private controls (minor: %s)", async (minor) => {
  routes((path) => path === "/play" ? overview() : path.startsWith("/matches") ? apiError("AGE_INELIGIBLE", 403)
    : path.endsWith("/divisions") ? page([{ id: "d1", name: "First division" }]) : page([league]));
  play(minor);
  await screen.findByText(/Competition is available/);
  expect(screen.queryByRole("button", { name: "Matches" })).toBeNull();
  expect(requested().some(([path]) => path.startsWith("/matches"))).toBe(!minor);
  press("Leagues");
  fill("City", "Boston"); fill("State", "MA");
  press("Find leagues");
  await waitPress(/View league/);
  await screen.findByText("First division");
  expect(screen.queryByRole("button", { name: /Join league|View standings/ })).toBeNull();
  press("Back to leagues"); press("Back to Play"); press("Leagues");
  expect((screen.getByLabelText("City") as HTMLInputElement).value).toBe("Boston");
  expect(requested().some(([path]) => path === "/leagues?city=Boston&state=MA")).toBe(true);
  press("Back to Play"); press("Leaderboards");
  expect(screen.queryByRole("switch")).toBeNull();
});

it("keeps independent competition controls available after a transient match-list outage", async () => {
  routes((path) => path === "/play" ? overview()
    : path.startsWith("/matches") ? apiError("UNAVAILABLE", 503)
      : path.endsWith("/visibility") ? Response.json({ visible: false })
        : path.endsWith("/divisions") || path === "/gauntlet/runs" ? page() : page([league]));
  play();
  await screen.findByText("We couldn't load your matches.");
  expect(screen.queryByText(/Competition is available/)).toBeNull();
  press("Leagues");
  await waitPress(/View league/);
  expect(await screen.findByRole("button", { name: "Join league" })).toBeTruthy();
  press("Back to leagues"); press("Back to Play"); press("Gauntlet");
  expect(await screen.findByRole("button", { name: "Start a run" })).toBeTruthy();
  press("Back to Play"); press("Leaderboards");
  expect(await screen.findByRole("switch", { name: /^Show me on leaderboards/ })).toBeTruthy();
  expect(screen.queryByText(/Only screened adults/)).toBeNull();
});

it("pops one league screen per Android hardware Back press", async () => {
  const listeners = new Set<Parameters<typeof BackHandler.addEventListener>[1]>();
  const platform = Platform.OS;
  Platform.OS = "android";
  const subscription = vi.spyOn(BackHandler, "addEventListener").mockImplementation((_event, listener) => {
    listeners.add(listener);
    return { remove: () => { listeners.delete(listener); } };
  });
  try {
    routes((path) => path === "/play" ? overview()
      : path.startsWith("/matches") ? page()
        : path.endsWith("/divisions") ? page([{ id: "d1", name: "First division" }])
          : path.endsWith("/standings") ? page() : page([league]));
    play();
    await screen.findByText("No matches yet.");
    press("Leagues");
    await waitPress(/View league/);
    await waitPress(/View standings/);
    for (const heading of ["Division standings", "League details", "Leagues"]) {
      await screen.findByRole("heading", { name: heading });
      expect(listeners.size).toBe(1);
      act(() => { expect([...listeners][0]?.()).toBe(true); });
    }
    await screen.findByRole("heading", { name: "Play" });
    expect(listeners.size).toBe(0);
  } finally {
    subscription.mockRestore();
    Platform.OS = platform;
  }
});

it("recovers a paid league entry through the owner GET and never pays again while processing", async () => {
  let reads = 0;
  routes((_path, method) => method === "POST" ? Response.json(enrollment, { status: 201 })
    : Response.json(++reads === 1 ? enrollment : reads === 2 ? { ...enrollment, paymentState: "processing", paymentAction: null }
      : { ...enrollment, status: "confirmed", paymentState: "succeeded", paymentAction: null, divisionId: "d1" }));
  const ui = <ThemeProvider mode="light"><LeagueEnrollment token="token" userId={account.id} leagueId="l1"
    divisions={[{ id: "d1", name: "First division" }]} onRestricted={noop} /></ThemeProvider>;
  const view = render(ui);
  await waitPress("Join league");
  await waitPress("Complete sandbox payment");
  expect(await screen.findByText("Confirming your entry")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Complete sandbox payment" })).toBeNull();
  view.unmount();
  render(ui);
  expect(await screen.findByText("League entry confirmed.")).toBeTruthy();
  expect(screen.getByText(/Assigned division: First division/)).toBeTruthy();
  expect(requested().map(([path, req]) => [path, req?.method])).toEqual([
    ["/leagues/l1/enrollments", "POST"], ["/leagues/l1/enrollments/e1", "GET"], ["/leagues/l1/enrollments/e1", "GET"],
    ["/leagues/l1/enrollments/e1", "GET"],
  ]);
});

it("does not show a stale payment action after replaying a lost join response", async () => {
  let joins = 0;
  routes((_path, method) => method === "POST"
    ? ++joins === 1 ? Promise.reject(new Error("interrupted")) : Response.json(enrollment)
    : Response.json({ ...enrollment, status: "cancelled", paymentState: "cancelled", paymentAction: null }));
  render(<ThemeProvider mode="light"><LeagueEnrollment token="token" userId={account.id} leagueId="l1"
    divisions={[]} onRestricted={noop} /></ThemeProvider>);
  await waitPress("Join league");
  await waitPress("Check status");
  await screen.findByText("League entry canceled.");
  expect(screen.queryByRole("button", { name: "Complete sandbox payment" })).toBeNull();
  const [first, second, read] = requested();
  expect(first?.[1]?.headers).toHaveProperty("Idempotency-Key", (second?.[1]?.headers as Record<string, string>)["Idempotency-Key"]);
  expect(read?.[0]).toBe("/leagues/l1/enrollments/e1");
});

it("recovers a lost enrollment response with the same key, then does not retry a full league automatically", async () => {
  let calls = 0;
  routes(() => ++calls === 1 ? Promise.reject(new Error("interrupted")) : apiError("LEAGUE_ENROLLMENT_UNAVAILABLE", 409));
  render(<ThemeProvider mode="light"><LeagueEnrollment token="token" userId={account.id} leagueId="l1"
    divisions={[]} onRestricted={noop} /></ThemeProvider>);
  await waitPress("Join league");
  await waitPress("Check status");
  expect(await screen.findByText("League entry is unavailable.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Complete sandbox payment" })).toBeNull();
  const keys = requested().map(([, request]) => new Headers(request?.headers).get("Idempotency-Key"));
  expect(keys[0]).toBeTruthy(); expect(keys).toEqual([keys[0], keys[0]]);
});

it("reads the owner resource from Location after a lost join response and never renders stale payment actions", async () => {
  let writes = 0;
  let reads = 0;
  routes((path, method) => {
    if (method === "POST") return ++writes === 1 ? Promise.reject(new Error("interrupted"))
      : Response.json(enrollment, { status: 201, headers: { Location: "/api/v1/leagues/l1/enrollments/canonical" } });
    expect(path).toBe("/leagues/l1/enrollments/canonical");
    return ++reads === 1 ? apiError("UNAVAILABLE", 503)
      : Response.json({ ...enrollment, paymentState: "processing", paymentAction: null });
  });
  render(<ThemeProvider mode="light"><LeagueEnrollment token="token" userId={account.id} leagueId="l1"
    divisions={[]} onRestricted={noop} /></ThemeProvider>);
  await waitPress("Join league");
  await waitPress("Check status");
  await screen.findByText("We couldn't check your entry. Check status before paying again.");
  expect(screen.queryByRole("button", { name: "Complete sandbox payment" })).toBeNull();
  press("Check status");
  await screen.findByText("Confirming your entry");
  expect(screen.queryByRole("button", { name: "Complete sandbox payment" })).toBeNull();
  expect(requested().map(([path]) => path)).toEqual([
    "/leagues/l1/enrollments", "/leagues/l1/enrollments", "/leagues/l1/enrollments/canonical", "/leagues/l1/enrollments/canonical",
  ]);
  const keys = requested().slice(0, 2).map(([, request]) => new Headers(request?.headers).get("Idempotency-Key"));
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
});

it("focuses invalid scheduling input and sends a time, but does not let the proposer accept it", async () => {
  const proposal = { id: "p", proposedByUserId: account.id, startsAt: time, endsAt: "2025-01-01T13:00:00Z" };
  routes((_path, method) => Response.json(method === "POST" ? { ...match, scheduleProposal: proposal } : match));
  detail();
  await waitPress("Send proposal");
  expect(document.activeElement).toBe(screen.getByLabelText(/Start date and time/));
  fill(/Start date and time/, "2025-01-01 12:00"); fill(/End date and time/, "2025-01-01 13:00");
  fill(/Time zone/, "Z");
  press("Send proposal");
  expect(await screen.findByText("Proposal sent. Waiting for your opponent.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Accept time" })).toBeNull();
  expect(button("Propose another time")).toBeTruthy();
  expect(requested().at(-1)?.[1]?.body).toBe(JSON.stringify({ startsAt: time, endsAt: proposal.endsAt }));
});

it("refreshes a conflicting accept and submits an independent score only after review", async () => {
  let reads = 0;
  const proposal = { id: "p", proposedByUserId: "p2", startsAt: time, endsAt: time };
  const reporting = { ...match, status: "awaiting_confirmation", scoreReports: [
    { reportedByUserId: "p2", reportedAt: time, sets: [{ playerAGames: 6, playerBGames: 0 }] },
  ] };
  routes((path, method) => method === "GET" ? Response.json(++reads === 1 ? { ...match, scheduleProposal: proposal } : reporting)
    : path.endsWith("/accept") ? apiError("MATCH_STATE_CONFLICT", 409) : Response.json({ ...reporting, status: "disputed" }));
  detail();
  await waitPress("Accept time");
  expect(await screen.findByText("The match time changed. Review the latest time.")).toBeTruthy();
  await waitPress("Match result");
  const first = screen.getByLabelText<HTMLInputElement>(/Set 1: Player one/);
  expect(first.value).toBe("");
  fill(/Set 1: Player one/, "4");
  fill(/Set 1: Player two/, "6");
  expect(screen.queryByRole("button", { name: "Submit score" })).toBeNull();
  button("Review score").focus();
  press("Review score");
  expect(screen.getByText(/Set 1: Player one 4, Player two 6/)).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Review your score" }));
  button("Submit score").focus();
  press("Submit score");
  await waitFor(() => expect(screen.getAllByText(/score reports differ/).length).toBeGreaterThan(0));
  expect(screen.queryByRole("button", { name: "Review score" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Match result" }));
});

it("focuses the Gauntlet heading when cancellation removes the action", async () => {
  routes((path, method) => path === "/play" ? overview() : path.startsWith("/matches") ? page()
    : path === "/gauntlet/runs" ? page([run])
      : Response.json(method === "POST" ? { ...run, status: "cancelled" } : run));
  play();
  await screen.findByText("No matches yet.");
  press("Gauntlet");
  await waitPress("View run");
  (await screen.findByRole("button", { name: "Cancel search" })).focus();
  press("Cancel search");
  await waitFor(() => expect(screen.queryByRole("button", { name: "Cancel search" })).toBeNull());
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Gauntlet" }));
});

it("refreshes a conflicting Gauntlet cancellation and then exposes only the returned assignment", async () => {
  let runReads = 0;
  routes((path, method) => path === "/play" ? overview() : path.startsWith("/matches") ? page()
    : path === "/gauntlet/runs" ? (method === "POST" ? Response.json(run, { status: 201 }) : page())
      : method === "POST" ? apiError("GAUNTLET_RUN_STATE_CONFLICT", 409)
        : Response.json(++runReads === 1 ? run : { ...run, status: "in_progress", currentMatchId: "m1" }));
  play();
  await screen.findByText("No matches yet.");
  press("Gauntlet");
  await screen.findByText("No Gauntlet runs yet.");
  await waitPress("Start a run");
  await waitPress("Cancel search");
  expect(await screen.findByText("A match has been assigned.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Cancel search" })).toBeNull();
  expect(button("View match")).toBeTruthy();
});

it("uses a labelled leaderboard scope and visibility switch, appends the cursor and saves opt-out", async () => {
  routes((path, method) => path === "/play" ? overview() : path.startsWith("/matches") ? page()
    : path.endsWith("/visibility") ? Response.json({ visible: method === "GET" })
      : path.includes("cursor=cursor2") ? page([{ rank: 2, displayName: "Second player", courtsideRating: 1494.1 }])
        : page([{ rank: 1, displayName: "First player", courtsideRating: 1520.7 }], "cursor2"));
  play();
  await screen.findByText("No matches yet.");
  press("Leaderboards");
  const toggle = await screen.findByRole("switch", { name: /^Show me on leaderboards/ });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(getComputedStyle(toggle).minHeight).toBe("44px");
  fireEvent.keyDown(screen.getByRole("radio", { name: "City" }), { key: " " });
  fill("City", "Boston"); fill("State", "MA"); press("Show rankings");
  expect(await screen.findByText("1521")).toBeTruthy();
  press("Load more");
  expect(await screen.findByText("Second player")).toBeTruthy();
  expect(screen.getByText("First player")).toBeTruthy();
  fireEvent.keyDown(toggle, { key: " " });
  expect(await screen.findByText("Leaderboard visibility is off.")).toBeTruthy();
  expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
});

it("keeps empty private rating information after a history retry", async () => {
  let calls = 0;
  routes(() => ++calls === 1 ? apiError("UNAVAILABLE", 503)
    : Response.json({ items: [], nextCursor: null, courtsideRating: 1500.4, ratingConfidence: "provisional" }));
  render(<ThemeProvider mode="light"><RatingHistory token="token" active onBack={noop} /></ThemeProvider>);
  expect(await screen.findByText("We couldn't load your rating history.")).toBeTruthy();
  press("Try again");
  expect(await screen.findByText("No rated matches yet.")).toBeTruthy();
  expect(screen.getByText("1500")).toBeTruthy();
  expect(screen.getByText("Provisional until five rated matches")).toBeTruthy();
});

it("hides a blocked participant immediately while retaining the authorized report context", async () => {
  routes((path) => path === "/matches/m1" ? Response.json(match) : Response.json({ id: "receipt" }));
  detail();
  expect(await screen.findByText("Player two")).toBeTruthy();
  press("Block player");
  await waitPress("Confirm block");
  expect(await screen.findByText("Player blocked.")).toBeTruthy();
  expect(screen.queryByText("Player two")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(button("Report")));
  press("Report");
  await waitPress("Send report");
  expect(await screen.findByText("Choose a reason.")).toBeTruthy();
  const reason = screen.getByRole("radio", { name: "Harassment" });
  const errorId = reason.getAttribute("aria-describedby");
  expect(errorId).toBeTruthy();
  expect(reason.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(errorId!)?.textContent).toBe("Choose a reason.");
  fireEvent.click(screen.getByRole("radio", { name: "Harassment" }));
  expect(reason.getAttribute("aria-invalid")).toBeNull();
  fill("Details (optional)", "Test report");
  press("Send report");
  expect(await screen.findByText("Report sent.")).toBeTruthy();
  expect(requested().find(([path]) => path === "/safety/reports")?.[1]?.body)
    .toBe(JSON.stringify({ target: { kind: "match", id: "m1" }, reason: "harassment", details: "Test report" }));
  expect(screen.queryByText("Player two")).toBeNull();
});

it("shows a stationary pending state and preserves report text when sending fails", async () => {
  let finish: (value: Response) => void = noop;
  routes((path) => path === "/matches/m1" ? Response.json(match)
    : new Promise<Response>((resolve) => { finish = resolve; }));
  detail();
  await waitPress("Report");
  fireEvent.click(screen.getByRole("radio", { name: "Harassment" }));
  fill("Details (optional)", "Keep this report text");
  press("Send report");
  expect(button("Sending report").getAttribute("aria-disabled")).toBe("true");
  expect(screen.queryByRole("progressbar")).toBeNull();
  finish(apiError("UNAVAILABLE", 503));
  await screen.findByText("We couldn't send your report. Try again.");
  expect((screen.getByLabelText("Details (optional)") as HTMLTextAreaElement).value).toBe("Keep this report text");
});

it("refreshes the private blocked-player list after removing an existing block", async () => {
  let removed = false;
  routes((_path, method) => {
    if (method === "DELETE") { removed = true; return new Response(null, { status: 204 }); }
    return removed ? page() : page([{ id: "b1", displayLabel: null, createdAt: time }]);
  });
  render(<ThemeProvider mode="light"><BlockedPlayers token="token" revision={0} onUnblocked={noop} /></ThemeProvider>);
  await waitPress("Unblock blocked player");
  expect(await screen.findByText("Block removed.")).toBeTruthy();
  await waitFor(() => expect(screen.queryByText("Blocked player")).toBeNull());
  expect(requested()[1]?.[0]).toBe("/safety/blocks/b1");
});
