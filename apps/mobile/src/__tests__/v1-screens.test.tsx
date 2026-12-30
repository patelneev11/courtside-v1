import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ThemeProvider } from "@courtside/ui/native";
import type { ReactNode } from "react";
import { View } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ClipHudFrame } from "../api/ai-coach";
import { Card } from "../design/glass";
import { Widget } from "../design/motion";
import { groupParks, parkName } from "../api/chicago-directory";
import { ChallengeScreen } from "../screens/ChallengeScreen";
import { CourtsScreen } from "../screens/CourtsScreen";
import { HomeScreen } from "../screens/HomeScreen";
import { HudOverlay, swingPath, videoRect } from "../screens/HudOverlay";
import { SignInScreen } from "../screens/SignInScreen";
import * as content from "../screens/marketing/content";
import { MarketingScreen } from "../screens/marketing/MarketingScreen";
import { getClipFeedback } from "../api/ai-coach";
import { parseAppLink } from "../links";
import { apiError } from "./auth-fixtures";

vi.mock("react-native", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-native")>(),
  findNodeHandle: () => null,
}));
vi.mock("expo-secure-store", () => ({ getItemAsync: async () => null }));

const fetchMock = vi.fn<typeof fetch>();
const page = (items: unknown[] = [], extra = {}) => Response.json({ items, nextCursor: null, ...extra });
const view = (node: ReactNode) => render(<ThemeProvider mode="dark">{node}</ThemeProvider>);
const rows = [
  { park: "HAMILTON (ALEXANDER)", park_no: "9", x_coord: "-87.6356", y_coord: "41.7630" },
  { park: "HAMILTON (ALEXANDER)", park_no: "9", x_coord: "-87.6358", y_coord: "41.7630" },
  { park: "LINCOLN (ABRAHAM)", park_no: "100", x_coord: "-87.6337", y_coord: "41.9214" },
  { park: "NO COORDINATES", park_no: "101" },
];

beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function routes(handler: (url: URL) => Response) {
  fetchMock.mockImplementation(async (input) => handler(new URL(String(input))));
}

const park = {
  id: "c1", parkName: "Test Park", neighborhood: "Lakeview", timezone: "America/Chicago", lat: 41.9, lng: -87.6, courtCount: 4,
  surface: "clay", venueType: "indoor", lit: true, lightsOffLocalTime: "23:00", access: "free_walk_up", maxGroupRunPlayers: null, liveStatus: null,
};
const session = (id: string, joinedCount: number, status = "open") => ({
  id, format: "doubles", maxPlayers: 4, joinedCount, waitlistCount: 0, status, myStatus: "not_joined",
  startsAt: "2099-06-01T15:00:00.000Z", endsAt: "2099-06-01T16:00:00.000Z",
});

/** A server without the Public Courts API, so only the city's open directory is available. */
function directoryRoutes(board: () => Response = () => page()) {
  routes((url) => {
    if (url.hostname === "data.cityofchicago.org") return Response.json(rows);
    if (url.pathname.includes("/public-courts")) return apiError("NOT_FOUND", 404);
    if (url.pathname.endsWith("/rating-history")) return page([], { courtsideRating: 1500, ratingConfidence: "provisional" });
    return board();
  });
}

function liveRoutes(at: Partial<typeof park> = {}) {
  routes((url) => {
    if (url.pathname.endsWith("/cities")) return page([
      { citySlug: "chicago", city: "Chicago", cityStatus: "active" },
      { citySlug: "new-york-city", city: "New York City", cityStatus: "planned" },
    ]);
    if (url.pathname.endsWith("/join")) return Response.json({ ...session("open", 4, "full"), myStatus: "joined" });
    if (url.pathname.endsWith("/runs")) return page([session("open", 3), session("full", 4, "full")]);
    if (url.pathname.endsWith("/matchmaking"))
      return page([{ playerId: "p", displayName: "Rally Partner", playstyle: "all_court", courtsideRating: 1512, selfReportedUtr: 5.5 }]);
    return page([{ ...park, ...at }]);
  });
}

it("groups city court rows into parks", () => {
  expect(parkName("HAMILTON (ALEXANDER)")).toBe("Alexander Hamilton");
  expect(["ASHE (ARTHUR) BEACH", "BELL (GEORGE,JR.)", "MCKINLEY (WILLIAM)"].map(parkName)).toEqual(["Arthur Ashe Beach", "George Bell Jr.", "William McKinley"]);
  expect(groupParks(rows).map((item) => [item.parkName, item.courtCount])).toEqual([["Abraham Lincoln", 1], ["Alexander Hamilton", 2]]);
  // Neighbouring parks stay apart, at about 11 m precision.
  const near = groupParks([{ park: "A", park_no: "1", x_coord: "-87.654321", y_coord: "41.891234" },
    { park: "B", park_no: "2", x_coord: "-87.651111", y_coord: "41.893456" }]);
  expect(near.map((park) => [park.lat, park.lng])).toEqual([[41.8912, -87.6543], [41.8935, -87.6511]]);
});

it("falls back to the city directory and hides live features the server does not have", async () => {
  directoryRoutes();
  const book = vi.fn();
  view(<CourtsScreen token="t" eligible onBookClub={book} />);
  expect(await screen.findByText("3 courts in 2 parks")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Alexander Hamilton, 2 courts" }));
  expect(screen.getByText("Surface: Not listed")).toBeTruthy();
  expect(screen.getByText("Lights: Not listed")).toBeTruthy();
  expect(screen.getByText(/check-ins and sessions aren't available/)).toBeTruthy();
  expect(screen.queryByText("Play at this park")).toBeNull();
  fireEvent.change(screen.getByLabelText("Search by park or neighborhood", { exact: false }), { target: { value: "lincoln" } });
  expect(screen.queryByRole("button", { name: "Alexander Hamilton, 2 courts" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Reserve a club court instead" }));
  expect(book).toHaveBeenCalledOnce();
});

it("shows venue details, spots left, Full sessions and compatible partners from the Courtside API", async () => {
  liveRoutes();
  view(<CourtsScreen token="t" eligible onBookClub={() => undefined} />);
  fireEvent.click(await screen.findByRole("button", { name: /^Test Park, 4 courts, Lakeview · Clay · Indoor · Lights · No recent check-ins$/ }));
  expect(screen.getByText("Surface: Clay")).toBeTruthy();
  expect(screen.getByText("Court availability and conditions haven't been reported.")).toBeTruthy();
  expect(await screen.findByRole("progressbar", { name: "1 spot left · 3 of 4 joined" })).toBeTruthy();
  expect(screen.getByRole("progressbar", { name: "Full · 4 of 4 joined" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Join waitlist" })).toBeTruthy();
  expect(await screen.findByText("All court · Elo 1512 · UTR 5.5")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Join session" }));
  expect(await screen.findByText("Session joined.")).toBeTruthy();
});

it("maps courts as live pins and filters them by capacity, surface and condition", async () => {
  routes((url) => url.pathname.endsWith("/cities") ? page([{ citySlug: "chicago", city: "Chicago", cityStatus: "active" }])
    : url.pathname.includes("/public-courts/") ? page() : page([park,
      { ...park, id: "full", parkName: "Busy Park", surface: "hard", liveStatus: {
        openCourts: 0, waitMinutes: 20, surfaceCondition: "damp", courtIssues: [], crowdedness: "full", checkInCountLast60m: 2,
        lastCheckInAt: "2030-01-01T00:00:00Z", isStale: false } }]));
  view(<CourtsScreen token="t" eligible onBookClub={() => undefined} />);
  expect(await screen.findByRole("button", { name: "Map pin, Busy Park, 4 courts, Reported full" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show: Full" }));
  expect(screen.queryByRole("button", { name: "Map pin, Test Park, 4 courts" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show: Clay" }));
  expect(screen.getByText("0 courts in 0 parks")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear search and filters" }));
  fireEvent.click(screen.getByRole("button", { name: "Show: Damp" }));
  fireEvent.click(screen.getByRole("button", { name: "Map pin, Busy Park, 4 courts, Reported full" }));
  expect(screen.getAllByText("Damp").length).toBeGreaterThan(1);
  expect(screen.getByRole("button", { name: "Zoom out" }).getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(screen.getByRole("button", { name: "Zoom out" }).getAttribute("aria-disabled")).not.toBe("true");
});

it("filters matched players by playstyle, UTR and Elo", async () => {
  liveRoutes();
  view(<CourtsScreen token="t" eligible onBookClub={() => undefined} />);
  fireEvent.click(await screen.findByRole("button", { name: /^Test Park, 4 courts, Lakeview/ }));
  expect(await screen.findByText("Rally Partner")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Playstyle: Counterpuncher" }));
  expect(screen.getByText("No players match those filters.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Playstyle: Counterpuncher" }));
  fireEvent.change(screen.getByLabelText("Near UTR (±1)", { exact: false }), { target: { value: "6" } });
  fireEvent.change(screen.getByLabelText("Near Elo (±150)", { exact: false }), { target: { value: "1500" } });
  expect(screen.getByText("Rally Partner")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Near Elo (±150)", { exact: false }), { target: { value: "2000" } });
  expect(screen.queryByText("Rally Partner")).toBeNull();
});

it("starts on Chicago and says the other cities are not live", async () => {
  liveRoutes();
  view(<CourtsScreen token="t" eligible onBookClub={() => undefined} />);
  fireEvent.click(await screen.findByRole("button", { name: "New York City, coming soon" }));
  expect(screen.getByText("New York City public courts are coming soon. Chicago is live now.")).toBeTruthy();
});

it("never offers leaderboard players as partners when matchmaking is unavailable", async () => {
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => String(input).includes("data.cityofchicago.org")
    ? Response.json([]) : Response.json({ error: { code: "NOT_FOUND", message: "no", details: {} } }, { status: 404 }));
  view(<CourtsScreen token="t" eligible onBookClub={() => undefined} />);
  expect(await screen.findByText("Hitting partner matching isn't available on this server yet.")).toBeTruthy();
  expect(screen.queryByText("Match players")).toBeNull();
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes("leaderboards"))).toBe(false);
});

it("offers a retry when the city's court data fails", async () => {
  routes((url) => url.hostname === "data.cityofchicago.org" ? new Response(null, { status: 500 }) : apiError("NOT_FOUND", 404));
  view(<CourtsScreen token="t" eligible={false} onBookClub={() => undefined} />);
  expect(await screen.findByText("Couldn't load courts.")).toBeTruthy();
});

it("shows only real empty states on Home for a new player", async () => {
  routes((url) => url.pathname.endsWith("/rating-history")
    ? page([], { courtsideRating: 1500, ratingConfidence: "provisional" }) : page());
  const go = vi.fn();
  view(<HomeScreen token="t" userId="u" isMinor={false} safetyRevision={0} go={go} />);
  for (const text of ["No upcoming match.", "Nothing booked yet.", "No sessions logged in the last 7 days.", "No posts yet.", "1500"])
    expect(await screen.findByText(text)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Book a court" }));
  expect(go).toHaveBeenCalledWith("Book");
});

it.each([
  ["America/Chicago", "2099-06-01T15:00:00.000Z", "2099-06-01T16:00:00.000Z"],
  ["America/Los_Angeles", "2099-06-01T17:00:00.000Z", "2099-06-01T18:00:00.000Z"],
])("saves a session at the park's local time in %s", async (timezone, startsAt, endsAt) => {
  liveRoutes({ timezone });
  view(<CourtsScreen token="t" eligible onBookClub={() => undefined} />);
  fireEvent.click(await screen.findByRole("button", { name: /^Test Park, 4 courts/ }));
  fireEvent.click(screen.getByRole("button", { name: "Start a session" }));
  fireEvent.change(screen.getByLabelText("Date (YYYY-MM-DD)", { exact: false }), { target: { value: "2099-06-01" } });
  fireEvent.change(screen.getByLabelText("Start time (HH:MM, 24-hour)", { exact: false }), { target: { value: "10:00" } });
  fireEvent.click(screen.getByRole("button", { name: "Create 1-hour session" }));
  expect(await screen.findByText("Session created.")).toBeTruthy();
  const create = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith("/runs") && init?.method === "POST")!;
  expect(JSON.parse(String(create[1]!.body))).toMatchObject({ startsAt, endsAt });
});

it("never sends a location that arrives after Cancel", async () => {
  let arrive: (position: unknown) => void = () => {};
  vi.stubGlobal("navigator", { geolocation: { getCurrentPosition: (done: typeof arrive) => { arrive = done; } } });
  routes((url) => url.pathname.endsWith("/cities") ? page([{ citySlug: "chicago", city: "Chicago", cityStatus: "active" }])
    : url.pathname.includes("/public-courts/") ? page() : page([park]));
  view(<CourtsScreen token="t" eligible onBookClub={() => undefined} />);
  fireEvent.click(await screen.findByRole("button", { name: /^Test Park, 4 courts/ }));
  fireEvent.click(screen.getByRole("button", { name: "Check in" }));
  fireEvent.change(screen.getByLabelText("Open courts (0 to 4)", { exact: false }), { target: { value: "0" } });
  fireEvent.change(screen.getByLabelText("Wait in minutes", { exact: false }), { target: { value: "30" } });
  fireEvent.click(screen.getByRole("button", { name: "Surface: Wet" }));
  fireEvent.click(screen.getByRole("button", { name: "Crowd: Full" }));
  fireEvent.click(screen.getByRole("button", { name: "Share location and submit" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await act(async () => arrive({ coords: { latitude: 41.9, longitude: -87.6 } }));
  expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/check-ins"))).toBe(false);
});

it("updates the map and keeps the park's report after a check-in", async () => {
  vi.stubGlobal("navigator", { geolocation: { getCurrentPosition: (done: (position: unknown) => void) => done({ coords: { latitude: 41.9, longitude: -87.6 } }) } });
  routes((url) => url.pathname.endsWith("/check-ins") ? Response.json({ liveStatus: {
      openCourts: 0, waitMinutes: 30, surfaceCondition: "wet", courtIssues: [], crowdedness: "full", checkInCountLast60m: 1,
      lastCheckInAt: "2030-01-01T00:00:00Z", isStale: false } })
    : url.pathname.endsWith("/cities") ? page([{ citySlug: "chicago", city: "Chicago", cityStatus: "active" }])
      : url.pathname.includes("/public-courts/") ? page() : page([park]));
  view(<CourtsScreen token="t" eligible onBookClub={() => undefined} />);
  fireEvent.click(await screen.findByRole("button", { name: /^Test Park, 4 courts/ }));
  fireEvent.click(screen.getByRole("button", { name: "Check in" }));
  fireEvent.change(screen.getByLabelText("Open courts (0 to 4)", { exact: false }), { target: { value: "0" } });
  fireEvent.change(screen.getByLabelText("Wait in minutes", { exact: false }), { target: { value: "30" } });
  fireEvent.click(screen.getByRole("button", { name: "Surface: Wet" }));
  fireEvent.click(screen.getByRole("button", { name: "Crowd: Full" }));
  fireEvent.click(screen.getByRole("button", { name: "Share location and submit" }));
  expect(await screen.findByRole("button", { name: "Map pin, Test Park, 4 courts, Reported full" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: /^Test Park, 4 courts, .*Reported full$/ }));
  expect(screen.getByText("0 of 4 courts open · 30 min wait")).toBeTruthy();
});

it("reads every page for Home and leaves past matches and future sessions out", async () => {
  const match = (id: string, name: string, startsAt: string) => ({ id, status: "scheduled", scheduledStartsAt: startsAt, scheduledEndsAt: null,
    playerA: { userId: "u", displayName: "Me" }, playerB: { userId: id, displayName: name } });
  const logged = (startsAt: number) => ({ id: String(startsAt), startsAt: new Date(startsAt).toISOString(), endsAt: new Date(startsAt + 3_600_000).toISOString() });
  routes((url) => {
    const second = url.searchParams.has("cursor");
    if (url.pathname.endsWith("/rating-history")) return page([], { courtsideRating: 1500, ratingConfidence: "provisional" });
    if (url.pathname.endsWith("/matches")) return second ? page([match("b", "Upcoming Uma", "2099-01-01T00:00:00Z")])
      : page([match("a", "Past Pat", "2020-01-01T00:00:00Z")], { nextCursor: "2" });
    if (url.pathname.endsWith("/bookings")) return second
      ? page([{ id: "k", status: "confirmed", startsAt: "2099-01-01T00:00:00Z" }]) : page([], { nextCursor: "2" });
    if (url.pathname.endsWith("/sessions")) return page([logged(Date.now() - 86_400_000), logged(Date.now() + 86_400_000)]);
    return page();
  });
  view(<HomeScreen token="t" userId="u" isMinor={false} safetyRevision={0} go={() => undefined} />);
  expect(await screen.findByText("You vs. Upcoming Uma")).toBeTruthy();
  expect(await screen.findByRole("button", { name: "View bookings" })).toBeTruthy();
  expect(await screen.findByText("1.0")).toBeTruthy();
  expect(screen.getByText("session")).toBeTruthy();
});

it("keeps minors off the Challenge leaderboard without requesting it", async () => {
  routes(() => page());
  view(<ChallengeScreen token="t" userId="u" isMinor active safetyRevision={0} activity={null} />);
  fireEvent.click(screen.getByRole("tab", { name: "Leaderboards" }));
  expect(screen.getByText(/Only screened adults/)).toBeTruthy();
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes("leaderboards"))).toBe(false));
});

const frame = (offsetMs: number, x: number): ClipHudFrame => ({
  offsetMs, racketHeadSpeedMps: null,
  points: [{ landmark: "right_elbow", x: 0.5, y: 0.5 }, { landmark: "right_wrist", x, y: 0.4 }, { landmark: "left_wrist", x: 0.3, y: 0.4 }],
  angles: [{ joint: "right_elbow", degrees: 121.6 }],
});

it("fits the HUD to the drawn video and traces the moving wrist up to the current time", () => {
  expect(videoRect({ width: 400, height: 200 }, { width: 100, height: 100 })).toEqual({ left: 100, top: 0, width: 200, height: 200 });
  expect(swingPath([frame(0, 0.5), frame(100, 0.7), frame(200, 0.9)], 100).map((point) => point.x)).toEqual([0.5, 0.7]);
});

it("toggles HUD layers", () => {
  const { rerender } = view(<HudOverlay frames={[frame(0, 0.5)]} frame={frame(0, 0.5)} layers={["Angles"]} />);
  expect(within(screen.getByTestId("hud-overlay")).getByText("122°")).toBeTruthy();
  rerender(<ThemeProvider mode="dark"><HudOverlay frames={[frame(0, 0.5)]} frame={frame(0, 0.5)} layers={[]} /></ThemeProvider>);
  expect(screen.queryByText("122°")).toBeNull();
});

it("draws the CV engine's foot connections in the tracking layer", () => {
  const feet: ClipHudFrame = { offsetMs: 0, angles: [], racketHeadSpeedMps: null,
    points: [{ landmark: "left_ankle", x: 0.4, y: 0.8 }, { landmark: "left_foot_index", x: 0.45, y: 0.9 }] };
  view(<HudOverlay frames={[feet]} frame={feet} layers={["Skeleton"]} />);
  expect(screen.getByTestId("hud-overlay").children).toHaveLength(3);
});

it("drops translucency when the system asks for reduced transparency", () => {
  const media = (matches: (query: string) => boolean) => vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
    matches: matches(query), addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(),
  })));
  const panel = () => {
    view(<Card><View testID="inside" /></Card>);
    return screen.getAllByTestId("inside").at(-1)!.parentElement!.style.backgroundColor;
  };
  media(() => false);
  expect(panel()).toBe("rgba(26, 31, 30, 0.72)");
  cleanup();
  media((query) => query.includes("transparency"));
  expect(panel()).toBe("rgb(26, 31, 30)");
  vi.unstubAllGlobals();
});

it("previews labelled sample Public Courts sessions and filters them like the reference page", () => {
  view(<MarketingScreen mode="dark" onToggleMode={vi.fn()} focusOnWeb={false} loading={false} sessionCheckFailed={false}
    onRetry={vi.fn()} onSignUp={vi.fn()} onSignIn={vi.fn()} />);
  expect(screen.getByText("Showing 6 sample sessions.")).toBeTruthy();
  expect(screen.getByText(/No court is reserved and no players are contacted/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Your UTR"), { target: { value: "7" } });
  expect(screen.getByText("Showing 3 sample sessions.")).toBeTruthy();
  expect(screen.queryByText("Waveland Tennis Courts")).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "Clay" }));
  expect(screen.getByText("Showing 1 sample session.")).toBeTruthy();
  expect(screen.getByText("Diversey Tennis Center")).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "All-court" }));
  expect(screen.getByText(/No sample sessions match these filters/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Your UTR"), { target: { value: "40" } });
  expect(screen.getByText(/Check your rating/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Reset" }));
  expect(screen.getByText("Showing 6 sample sessions.")).toBeTruthy();
  const logo = screen.getAllByRole("img", { name: "Courtside" })[0]!;
  expect((logo.firstElementChild as HTMLElement).style.height).toBe("35px");
});

it("outlines a widget while it is hovered or touched", () => {
  view(<Widget highlight="rgb(200, 90, 50)"><View testID="widget-child" /></Widget>);
  const panel = screen.getByTestId("widget-child").parentElement!;
  expect(getComputedStyle(panel).borderTopColor).not.toBe("rgb(200, 90, 50)");
  fireEvent.touchStart(panel, { touches: [{ identifier: 1, target: panel }], changedTouches: [{ identifier: 1, target: panel }] });
  expect(getComputedStyle(screen.getByTestId("widget-child").parentElement!).borderTopColor).toBe("rgb(200, 90, 50)");
});

it("keeps the marketing sign-in entry available while the session is still being checked", () => {
  const signIn = vi.fn();
  view(<MarketingScreen mode="dark" onToggleMode={() => undefined} focusOnWeb={false} loading sessionCheckFailed={false}
    onRetry={() => undefined} onSignUp={() => undefined} onSignIn={signIn} />);
  fireEvent.click(within(screen.getByRole("banner")).getByRole("button", { name: "Get on court" }));
  expect(signIn).toHaveBeenCalledOnce();
});

const challenge = {
  id: "w", name: "Weekly court time", scope: "city", type: "court_time_minutes", unit: "minutes", window: "weekly",
  status: "active", startsAt: "2099-06-01T00:00:00.000Z", endsAt: "2099-06-08T00:00:00.000Z",
};
const entry = { rank: 1, playerId: "u", displayName: "Me", score: 120, unit: "minutes", achievedAt: "2099-06-02T00:00:00.000Z", verifiedActivityCount: 2 };

it("joins a challenge and ranks verified entries", async () => {
  let joined = false;
  routes((url) => {
    if (url.pathname.endsWith("/enrollments")) { joined = true; return Response.json({ challengeId: "w" }, { status: 201 }); }
    if (url.pathname.endsWith("/leaderboard")) return page(joined ? [entry] : [], { myEntry: joined ? entry : null, myEnrollment: joined ? { challengeId: "w", joinedAt: "2030-01-01T00:00:00Z", status: "enrolled" } : null });
    return page([challenge]);
  });
  view(<ChallengeScreen token="t" userId="u" isMinor={false} active safetyRevision={0} activity={null} />);
  fireEvent.click(await screen.findByRole("button", { name: "Join challenge" }));
  expect(await screen.findByText("Your rank #1 · 120 minutes")).toBeTruthy();
  expect(screen.getByText("Me (You)")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Leave challenge" })).toBeTruthy();
});

beforeEach(() => vi.stubEnv("EXPO_PUBLIC_APP_LINK_HOST", "courtside.example"));
it("ignores links from other schemes and hosts", () => {
  expect(parseAppLink("evil://app/play")).toBeUndefined();
  expect(parseAppLink("https://evil.example/app/play")).toBeUndefined();
  expect(parseAppLink("https://courtside.example.evil.test/sign-in")).toBeUndefined();
});

it("keeps an unranked enrolled player enrolled", async () => {
  routes((url) => url.pathname.endsWith("/leaderboard")
    ? page([], { myEntry: null, myEnrollment: { challengeId: "w", joinedAt: "2030-01-01T00:00:00Z", status: "enrolled" } })
    : page([challenge]));
  view(<ChallengeScreen token="t" userId="u" isMinor={false} active safetyRevision={0} activity={null} />);
  expect(await screen.findByRole("button", { name: "Leave challenge" })).toBeTruthy();
});

it("says when the server has no challenges API", async () => {
  routes(() => apiError("NOT_FOUND", 404));
  view(<ChallengeScreen token="t" userId="u" isMinor={false} active safetyRevision={0} activity={null} />);
  expect(await screen.findByText("Challenges aren't available on this server yet.")).toBeTruthy();
});

it("maps allowlisted app links and ignores unsafe next paths", () => {
  expect(parseAppLink("courtside://sign-in?plan=masters")).toEqual({ screen: "sign-in", tab: "Home" });
  expect(parseAppLink("https://courtside.example/sign-up?next=/app/public-courts")).toEqual({ screen: "sign-up", tab: "Courts" });
  for (const query of ["sign-in&", "complete"]) {
    expect(parseAppLink(`https://courtside.example/?google_auth=${query}`)).toEqual({ screen: "sign-in", tab: "Home" });
  }
  expect(parseAppLink("https://courtside.example/?google_auth=sign-in&next=/app/public-courts")).toEqual({ screen: "sign-in", tab: "Courts" });
  expect(parseAppLink("courtside://app/challenge")).toEqual({ screen: "app", tab: "Challenges" });
  for (const next of ["//evil.test", "https://evil.test/app/book", "/%2Fevil", "/app\\book"])
    expect(parseAppLink(`courtside://sign-in?next=${next}`)).toEqual({ screen: "sign-in", tab: "Home" });
  expect(parseAppLink("https://courtside.example/pricing")).toBeUndefined();
  expect(parseAppLink("https://courtside.example/auth/google/complete")).toEqual({ screen: "sign-in", tab: "Home" });
  expect(parseAppLink("https://courtside.example/#state=s&id_token=t")).toBeUndefined();
  expect(parseAppLink("https://courtside.example/#pricing")).toBeUndefined();
});

it("reads CV pose frames, stroke phases and biomechanics into the HUD", async () => {
  const biomechanics = { kneeBendDeg: { measurementStatus: "measured", value: 41 } };
  routes(() => Response.json({ hud: {
    durationMs: 100, frames: [], markers: [], biomechanics,
    poseFrames: [{ frameIndex: 0, timestampMs: 0, landmarks: [{ name: "right_wrist", x: 0.5, y: 0.4, confidence: 1 }] }],
    strokePhases: [{ phase: "trophy", timestampMs: 40, frameIndex: 1, confidence: 1 }],
  } }));
  const { hud } = await getClipFeedback("t", "j");
  expect(hud.frames).toEqual([{ offsetMs: 0, points: [{ landmark: "right_wrist", x: 0.5, y: 0.4 }], angles: [], racketHeadSpeedMps: null }]);
  expect(hud.markers).toEqual([{ phase: "trophy", offsetMs: 40 }]);
});

it("has one marketing sign-in entry and answers pricing questions on demand", () => {
  view(<MarketingScreen mode="light" onToggleMode={vi.fn()} focusOnWeb={false} loading={false} sessionCheckFailed={false}
    onRetry={vi.fn()} onSignUp={vi.fn()} onSignIn={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  const question = screen.getByRole("button", { name: "How does the free trial work?" });
  expect(question.getAttribute("aria-expanded")).toBe("false");
  expect(question.textContent).toContain("+");
  expect(content.faq).toHaveLength(5);
  fireEvent.click(question);
  expect(question.getAttribute("aria-expanded")).toBe("true");
  expect(question.textContent).toContain("−");
  expect(screen.getByText(/Grand Slam includes one month free/)).toBeTruthy();
  fireEvent.click(question);
  expect(screen.queryByText(/Grand Slam includes one month free/)).toBeNull();
});

it("sits the sign-in player down while the password is private and says Google sign-in is unavailable", async () => {
  routes(() => apiError("GOOGLE_OAUTH_NOT_CONFIGURED", 503));
  view(<SignInScreen initialEmail="" accountCreated={false} onAuthenticated={vi.fn()} onAgeBlocked={vi.fn()} onSwitch={vi.fn()} />);
  const password = screen.getByLabelText("Password, required");
  expect(screen.getByRole("img", { name: "Tennis player serving" })).toBeTruthy();
  fireEvent.focus(password);
  expect(screen.getByRole("img", { name: "Tennis player sitting down" })).toBeTruthy();
  fireEvent.blur(password);
  expect(screen.getByRole("img", { name: "Tennis player serving" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show password" }));
  fireEvent.focus(password);
  expect(screen.getByRole("img", { name: "Tennis player serving" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
  expect(screen.getByRole("img", { name: "Tennis player sitting down" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
  expect(await screen.findByText(/Google sign-in isn't available yet/)).toBeTruthy();
});
