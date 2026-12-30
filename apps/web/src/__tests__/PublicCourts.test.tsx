import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { PublicCourts } from "@/components/PublicCourts";
import * as appShell from "@/components/AppShell";
import snapshot from "@/lib/chicago-public-courts.json";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const activeCourt = {
  id: "court", parkName: "Live Tennis Courts", lat: 41.95, lng: -87.7, courtCount: 3,
  sourceUrl: "https://www.chicagoparkdistrict.com/parks-facilities/abbott-tennis-court",
  verifiedAt: "2026-12-30T12:00:00Z", maxGroupRunPlayers: 6, liveStatus: null,
};
const defaultPreferences = { optedIn: false, interestedCourtIds: [], sharePlaystyle: false, shareRating: "none" };
const report = { openCourts: 2, waitMinutes: 5, surfaceCondition: "dry", courtIssues: ["nets_damaged"],
  crowdedness: "moderate", isStale: true, checkInCountLast60m: 3, lastCheckInAt: "2026-12-30T12:00:00Z" };
const futureRun = {
  id: "run", courtId: "court", format: "singles", maxPlayers: 2, startsAt: "2099-01-02T12:00:00.000Z",
  endsAt: "2099-01-02T13:00:00.000Z", status: "full", joinedCount: 2, waitlistCount: 0, myStatus: "not_joined",
};
const fail = (code: string, status = 403) => Response.json({ error: { code } }, { status });
type Route = (path: string, request: RequestInit) => Response | Promise<Response> | undefined;

async function openLiveCourt(route: Route = () => undefined, ageFlag: { isMinor?: unknown } = { isMinor: false }) {
  vi.spyOn(appShell, "useAccount").mockReturnValue({
    id: "player", roles: ["player"], isMinor: ageFlag.isMinor as boolean, email: "player@example.test", emailVerified: null,
    name: null, image: null, createdAt: "", updatedAt: "",
  });
  const fetch = vi.fn(async (path: string, request: RequestInit = {}) => {
    const reply = route(path, request);
    if (reply) return reply;
    if (path.endsWith("/cities")) return Response.json({
      items: [{ citySlug: "chicago", city: "Chicago", cityStatus: "active" }], nextCursor: null,
    });
    if (path === "/api/v1/public-courts?city=chicago") return Response.json({ items: [activeCourt], nextCursor: null });
    if (path.endsWith("/court")) return Response.json(activeCourt);
    if (path.endsWith("/matchmaking-preferences")) return Response.json(defaultPreferences);
    if (path.endsWith("/runs")) return Response.json({ items: [], nextCursor: null });
    if (path.endsWith("/auth/session")) return Response.json({ csrfToken: "court-csrf" });
    throw new Error("Unexpected request: " + path);
  });
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  render(<PublicCourts />);
  await user.click(screen.getByRole("button", { name: "List" }));
  await user.click(await screen.findByRole("button", { name: "View court details" }));
  return { user, fetch };
}

async function fillCheckIn(user: ReturnType<typeof userEvent.setup>) {
  const form = await screen.findByRole("form", { name: "Court check-in" });
  await user.type(within(form).getByLabelText("Open courts"), "2");
  await user.type(within(form).getByLabelText("Wait in minutes"), "5");
  await user.selectOptions(within(form).getByLabelText("Surface condition"), "dry");
  await user.selectOptions(within(form).getByLabelText("Crowdedness"), "moderate");
  await user.click(within(form).getByLabelText("Nets damaged"));
  return within(form);
}

function stubGeolocation(getCurrentPosition: Geolocation["getCurrentPosition"]) {
  vi.stubGlobal("navigator", new Proxy(navigator, {
    get(target, key) { return key === "geolocation" ? { getCurrentPosition } : Reflect.get(target, key, target); },
  }));
}

it("requests one-time location after consent and posts only rounded coordinates", async () => {
  const getCurrentPosition = vi.fn((success) => success({ coords: { latitude: 41.95177, longitude: -87.69714 } }));
  stubGeolocation(getCurrentPosition);
  const { user, fetch } = await openLiveCourt((path) => path.endsWith("/check-ins")
    ? Response.json({ checkIn: {}, liveStatus: report }, { status: 201 }) : undefined);
  const form = await fillCheckIn(user);
  const submit = form.getByRole("button", { name: "Submit check-in" });
  expect(submit).toHaveProperty("disabled", true);
  await user.click(submit);
  expect(getCurrentPosition).not.toHaveBeenCalled();
  await user.click(form.getByLabelText(/Allow a one-time location check/));
  expect(getCurrentPosition).not.toHaveBeenCalled();
  await user.click(submit);
  expect(await screen.findByText("Check-in submitted.")).toBeTruthy();
  expect(screen.getByText("Stale check-in report.")).toBeTruthy();
  expect(screen.getByText("Estimated open courts")).toBeTruthy();
  expect(getCurrentPosition).toHaveBeenCalledTimes(1);
  const request = fetch.mock.calls.find(([path]) => path.endsWith("/check-ins"))?.[1];
  expect(request?.headers).toMatchObject({ "X-CSRF-Token": "court-csrf", "Idempotency-Key": expect.any(String) });
  expect(JSON.parse(String(request?.body))).toEqual({
    openCourts: 2, waitMinutes: 5, surfaceCondition: "dry", courtIssues: ["nets_damaged"], crowdedness: "moderate",
    proximityConsent: true, proximity: { lat: 41.95, lng: -87.7 },
  });
  expect(submit).toHaveProperty("disabled", true);
});

it("reuses a check-in key after failure until the form changes or the request succeeds", async () => {
  let requests = 0;
  stubGeolocation(vi.fn((success) => success({ coords: { latitude: 41.95, longitude: -87.7 } })));
  const { user, fetch } = await openLiveCourt((path) => path.endsWith("/check-ins") ?
    (++requests <= 2 ? fail("UNKNOWN", 500) : Response.json({ liveStatus: null })) : undefined);
  const form = await fillCheckIn(user);
  async function submit() {
    await user.click(form.getByLabelText(/Allow a one-time location check/));
    await user.click(form.getByRole("button", { name: "Submit check-in" }));
  }
  await submit();
  await screen.findByText("We couldn’t submit your check-in. Try again.");
  await submit();
  await screen.findByText("We couldn’t submit your check-in. Try again.");
  await user.type(form.getByLabelText("Private note (optional)"), "Nets need repair");
  await submit();
  await screen.findByText("Check-in submitted.");
  await submit();
  await screen.findByText("Check-in submitted.");
  const keys = fetch.mock.calls.filter(([path]) => path.endsWith("/check-ins"))
    .map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"));
  expect(keys).toHaveLength(4);
  expect(keys[0]).toEqual(expect.any(String));
  expect(keys[1]).toBe(keys[0]);
  expect(new Set(keys).size).toBe(3);
});

it("explains denied location and out-of-radius check-in separately", async () => {
  const getCurrentPosition = vi.fn().mockImplementationOnce((_success, failure) => failure({ code: 1 }))
    .mockImplementationOnce((success) => success({ coords: { latitude: 42, longitude: -88 } }));
  stubGeolocation(getCurrentPosition);
  const { user, fetch } = await openLiveCourt((path) => path.endsWith("/check-ins") ? fail("COURT_PROXIMITY_REQUIRED") : undefined);
  const form = await fillCheckIn(user);
  async function submit() {
    await user.click(form.getByLabelText(/Allow a one-time location check/));
    await user.click(form.getByRole("button", { name: "Submit check-in" }));
  }
  await submit();
  expect(await screen.findByText(/Location access was denied/)).toBeTruthy();
  expect(fetch.mock.calls.some(([path]) => path.endsWith("/check-ins"))).toBe(false);
  await submit();
  expect(await screen.findByText("Check in within 2 km of this court.")).toBeTruthy();
});

it("loads hitting partners for the selected run and can return to court-wide results", async () => {
  const { user, fetch } = await openLiveCourt((path) => {
    if (path.endsWith("/matchmaking-preferences")) return Response.json({ ...defaultPreferences, optedIn: true });
    if (path.endsWith("/runs")) return Response.json({ items: [futureRun], nextCursor: null });
    if (path.includes("/matchmaking")) return Response.json({ items: [], nextCursor: null });
  });
  await screen.findByText("No hitting partners found for this court.");
  await user.click(await screen.findByRole("button", { name: /Matching players for Singles/ }));
  await screen.findByText("No hitting partners found for this run.");
  expect(fetch.mock.calls.map(([path]) => path)).toContain(`/api/v1/public-courts/court/matchmaking?runId=${futureRun.id}`);
  await user.click(screen.getByRole("button", { name: "Show all court partners" }));
  await screen.findByText("No hitting partners found for this court.");
});

it("creates a run and displays the server's waitlist and leave results", async () => {
  const created = { ...futureRun, id: "new-run", format: "doubles", maxPlayers: 4, joinedCount: 1, status: "open", myStatus: "joined" };
  let target = futureRun;
  let saved = false;
  const { user, fetch } = await openLiveCourt((path, request) => {
    if (path.endsWith("/runs")) {
      if (request.method === "POST") {
        saved = true;
        return Response.json(created, { status: 201 });
      }
      return Response.json({ items: saved ? [target, created] : [target], nextCursor: null });
    }
    if (path.endsWith("/join")) {
      if (request.method === "DELETE") {
        target = futureRun;
        return new Response(null, { status: 204 });
      }
      target = { ...futureRun, myStatus: "waitlisted", waitlistCount: 1 };
      return Response.json(target);
    }
  });
  await screen.findByRole("list", { name: "Court runs" });
  const form = within(await screen.findByRole("form", { name: "Create run" }));
  await user.selectOptions(form.getByLabelText("Format"), "doubles");
  expect(form.getByLabelText("Maximum players")).toHaveProperty("value", "4");
  fireEvent.change(form.getByLabelText("Starts at (local time)"), { target: { value: "2099-01-02T12:00" } });
  fireEvent.change(form.getByLabelText("Ends at (local time)"), { target: { value: "2099-01-02T19:00" } });
  await user.click(form.getByRole("button", { name: "Create run" }));
  expect(screen.getByText(/within six hours/)).toBeTruthy();
  fireEvent.change(form.getByLabelText("Ends at (local time)"), { target: { value: "2099-01-02T13:00" } });
  await user.click(form.getByText("Matchmaking criteria (optional)"));
  await user.selectOptions(form.getByLabelText("Preferred playstyle"), "all_court");
  await user.click(form.getByRole("button", { name: "Create run" }));
  expect(await screen.findByText("Run created.")).toBeTruthy();
  const create = fetch.mock.calls.find(([path, request]) => path.endsWith("/runs") && request?.method === "POST");
  expect(JSON.parse(String(create?.[1]?.body))).toMatchObject({ format: "doubles", maxPlayers: 4, matchmakingCriteria: { playstyle: "all_court" } });
  let otherRun = within((await screen.findByText("Singles · Full")).closest("li")!);
  await user.click(otherRun.getByRole("button", { name: "Join waitlist" }));
  expect(await screen.findByText("You joined the waitlist.")).toBeTruthy();
  otherRun = within((await screen.findByText("Singles · Full")).closest("li")!);
  expect(otherRun.getByText(/2 \/ 2 joined · 1 on waitlist/)).toBeTruthy();
  await user.click(otherRun.getByRole("button", { name: "Leave run" }));
  expect(await screen.findByText("You left the run.")).toBeTruthy();
  expect(await screen.findByRole("button", { name: "Join waitlist" })).toBeTruthy();
});

it("shows a server-side waitlist promotion the next time runs are refreshed", async () => {
  let run = futureRun, response: Promise<Response> | undefined;
  let failRefresh!: (response: Response) => void;
  const { user } = await openLiveCourt((path) => {
    if (path.endsWith("/runs")) return response ?? Response.json({ items: [run], nextCursor: null });
    if (path.endsWith("/join")) {
      run = { ...futureRun, myStatus: "waitlisted", waitlistCount: 1 };
      return Response.json(run);
    }
  });
  await user.click(await screen.findByRole("button", { name: "Join waitlist" }));
  await screen.findByText(/1 on waitlist · Waitlisted/);
  const form = screen.getByRole("form", { name: "Create run" });
  const start = within(form).getByLabelText("Starts at (local time)");
  const end = within(form).getByLabelText("Ends at (local time)");
  await user.click(within(form).getByText("Matchmaking criteria (optional)"));
  const playstyle = within(form).getByLabelText("Preferred playstyle");
  fireEvent.change(start, { target: { value: "2099-02-01T12:00" } });
  fireEvent.change(end, { target: { value: "2099-02-01T13:00" } });
  await user.selectOptions(playstyle, "all_court");
  response = new Promise((resolve) => { failRefresh = resolve; });
  await user.click(screen.getByRole("button", { name: "Refresh runs" }));
  expect(screen.getByText("Loading runs…")).toBeTruthy();
  expect(screen.getByRole("form", { name: "Create run" })).toBe(form);
  failRefresh(fail("UNKNOWN", 500));
  const retry = await screen.findByRole("button", { name: "Retry runs" });
  expect(screen.getByRole("form", { name: "Create run" })).toBe(form);
  run = { ...run, myStatus: "joined", waitlistCount: 0 };
  response = undefined;
  await user.click(retry);
  await screen.findByText(/0 on waitlist · Joined/);
  expect(screen.getByRole("form", { name: "Create run" })).toBe(form);
  expect(start).toHaveProperty("value", "2099-02-01T12:00");
  expect(end).toHaveProperty("value", "2099-02-01T13:00");
  expect(playstyle).toHaveProperty("value", "all_court");
});

it("uses a fresh join key after leaving a run whose first join response was lost", async () => {
  const otherRun = { ...futureRun, id: "other", format: "doubles", myStatus: "joined" };
  let target = futureRun;
  let showOther = true;
  const { user, fetch } = await openLiveCourt((path, request) => {
    if (path.endsWith("/runs")) {
      return Response.json({ items: showOther ? [target, otherRun] : [target], nextCursor: null });
    }
    if (path.endsWith("/other/join") && request.method === "DELETE") {
      showOther = false;
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/run/join")) {
      if (request.method === "DELETE") {
        target = futureRun;
        return new Response(null, { status: 204 });
      }
      target = { ...futureRun, myStatus: "waitlisted", waitlistCount: 1 };
      return showOther ? fail("UNKNOWN", 500) : Response.json(target);
    }
  });
  await user.click(await screen.findByRole("button", { name: "Join waitlist" }));
  await screen.findByText("We couldn’t update the run. Try again.");
  await user.click(screen.getByRole("button", { name: "Leave run" }));
  await user.click(await screen.findByRole("button", { name: "Leave run" }));
  await user.click(await screen.findByRole("button", { name: "Join waitlist" }));
  await screen.findByText("You joined the waitlist.");
  const keys = fetch.mock.calls.filter(([path, request]) => path.endsWith("/run/join") && request?.method === "POST")
    .map(([, request]) => new Headers(request?.headers).get("Idempotency-Key"));
  expect(keys).toEqual([expect.any(String), expect.any(String)]);
  expect(keys[1]).not.toBe(keys[0]);
});

it("discovers only shared details after opt-in is saved", async () => {
  const { user, fetch } = await openLiveCourt((path, request) => {
    if (path.endsWith("/matchmaking-preferences") && request.method === "PUT") return Response.json(JSON.parse(String(request.body)));
    if (path.endsWith("/matchmaking")) return Response.json({ items: [{
      playerId: "partner", displayName: "Shared name", playstyle: "all_court", courtsideRating: 1250, email: "private@example.test",
    }], nextCursor: null });
  });
  const form = within(await screen.findByRole("form", { name: "Matchmaking preferences" }));
  expect(form.getByLabelText("Share my rating")).toHaveProperty("value", "none");
  await user.click(form.getByLabelText("Opt in to matchmaking"));
  await user.click(form.getByLabelText("I’m interested in this court"));
  await user.click(form.getByLabelText("Share my playstyle"));
  await user.selectOptions(form.getByLabelText("Share my rating"), "courtside_elo");
  await user.click(form.getByLabelText("Hitting"));
  expect(fetch.mock.calls.some(([path]) => path.endsWith("/matchmaking"))).toBe(false);
  await user.click(form.getByRole("button", { name: "Save matchmaking preferences" }));
  expect(await screen.findByText("Shared name")).toBeTruthy();
  expect(screen.getByText("Courtside Elo: 1250")).toBeTruthy();
  expect(screen.queryByText(/private@example.test|Self-reported UTR:/)).toBeNull();
  const save = fetch.mock.calls.find(([, request]) => request?.method === "PUT");
  expect(JSON.parse(String(save?.[1]?.body))).toEqual({ optedIn: true, interestedCourtIds: ["court"],
    sharePlaystyle: true, shareRating: "courtside_elo", preferredFormats: ["hitting"] });
  await user.click(form.getByLabelText("Opt in to matchmaking"));
  await user.click(form.getByRole("button", { name: "Save matchmaking preferences" }));
  await waitFor(() => expect(screen.queryByText("Shared name")).toBeNull());
});

it.each([true, false])("blocks live writes for a minor or an API age rejection (minor: %s)", async (isMinor) => {
  const { fetch } = await openLiveCourt((path) => path.endsWith("/matchmaking-preferences") ? fail("AGE_INELIGIBLE") : undefined, { isMinor });
  expect(await screen.findByText(/age-verified adult players only/)).toBeTruthy();
  expect(screen.queryByRole("form")).toBeNull();
  expect(fetch.mock.calls.some(([path]) => path.endsWith("/runs"))).toBe(false);
  expect(fetch.mock.calls.some(([path]) => path.endsWith("/matchmaking-preferences"))).toBe(!isMinor);
});

it.each([{}, { isMinor: null }, { isMinor: "false" }])("fails closed for an unknown adult status (%j)", async (ageFlag) => {
  const locate = vi.fn();
  stubGeolocation(locate);
  const { fetch } = await openLiveCourt(undefined, ageFlag);
  await screen.findByText(/age-verified adult players only/);
  expect(screen.queryByRole("form")).toBeNull();
  expect(locate).not.toHaveBeenCalled();
  expect(fetch.mock.calls.some(([path]) => /\/(check-ins|runs|matchmaking)/.test(path))).toBe(false);
});

it("includes only unique tennis facility coordinates in the official snapshot", () => {
  expect(snapshot).toHaveLength(128);
  expect(new Set(snapshot.map(({ latitude, longitude }) => `${latitude},${longitude}`)).size).toBe(snapshot.length);
  expect(snapshot.every(({ name }) => /tennis/i.test(name))).toBe(true);
  expect(snapshot).toContainEqual({
    name: "McFetridge Tennis Court - Indoor", address: "3843 N. California Ave., Chicago, 60618",
    slug: "mcfetridge-tennis-court-indoor", latitude: 41.9517076, longitude: -87.6970874,
  });
});

it("finds real Chicago park courts and does not present live activity as available", async () => {
  render(<PublicCourts />);
  await userEvent.click(screen.getByRole("button", { name: "List" }));
  await userEvent.type(screen.getByRole("searchbox", { name: "Find a court" }), "abbott");
  expect(screen.getByRole("link", { name: "Park details for Abbott Tennis Court" }).getAttribute("href"))
    .toBe("https://www.chicagoparkdistrict.com/parks-facilities/abbott-tennis-court");
  expect(screen.getByRole("link", { name: "Get directions to Abbott Tennis Court" }).getAttribute("href"))
    .toMatch(/^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=/);
  expect(screen.getByText("Verified Dec 29, 2026")).toBeTruthy();
  expect(screen.queryByLabelText("Surface")).toBeNull();
  expect(screen.queryByRole("link", { name: "Park details for Ada Tennis Court" })).toBeNull();
  expect(screen.getByText(/Live conditions and player check-ins aren’t available yet/)).toBeTruthy();
  expect(screen.getByText(/Court counts, surfaces, and capacity limits aren’t listed/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Public court matchmaking" })).toBeTruthy();
  expect(screen.getByText(/similar playstyle and UTR or Courtside Elo isn’t available yet/)).toBeTruthy();
  await userEvent.type(screen.getByRole("searchbox"), " no-result");
  expect(screen.getByRole("status").textContent).toBe("No courts match your search.");
});

it("uses the directory contract and encoded detail route for verified live facts", async () => {
  const court = {
    id: "test/identifier", parkName: "Court from the API", neighborhood: "Example neighborhood", lat: 41.9, lng: -87.6,
    courtCount: 3, surface: "clay", venueType: "outdoor", lit: true, access: "free_walk_up",
    lightsOffLocalTime: "21:00", verifiedAt: "2026-12-30T12:00:00Z", liveStatus: null,
    sourceUrl: "https://www.chicagoparkdistrict.com/parks-facilities/abbott-tennis-court",
  };
  const fetchCourt = vi.fn(async (path: string) => {
    if (path.endsWith("/cities")) return Response.json({
      items: [{ citySlug: "chicago", city: "Chicago", cityStatus: "active" },
        { citySlug: "new-york-city", city: "New York City, NY", cityStatus: "planned" }], nextCursor: null,
    });
    return Response.json(path.includes("?") ? { items: [court], nextCursor: null } : court);
  });
  vi.stubGlobal("fetch", fetchCourt);
  const user = userEvent.setup();
  render(<PublicCourts />);
  expect(await screen.findByRole("option", { name: "New York City, NY — Coming soon" })).toHaveProperty("disabled", true);
  expect(fetchCourt).toHaveBeenCalledWith("/api/v1/public-courts/cities", expect.anything());
  expect(screen.getByLabelText("City")).toHaveProperty("value", "chicago");
  await user.click(screen.getByRole("button", { name: "List" }));
  await screen.findByText("Court from the API");
  expect(screen.getByText("49 E. 95th St., Chicago, 60619")).toBeTruthy();
  expect(fetchCourt).toHaveBeenCalledWith("/api/v1/public-courts?city=chicago", expect.anything());
  for (const [label, value] of [["Neighborhood", court.neighborhood], ["Surface", court.surface], ["Venue", court.venueType], ["Lighting", "true"]]) {
    await user.selectOptions(screen.getByLabelText(label), value);
  }
  expect(screen.getByText("Verified Dec 30, 2026")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "View court details" }));
  expect(fetchCourt).toHaveBeenCalledWith("/api/v1/public-courts/test%2Fidentifier", expect.anything());
  expect(await screen.findByText("No recent check-ins.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Map" }));
  await user.click(await screen.findByRole("button", { name: "Court from the API" }));
  expect(await screen.findByText("No recent check-ins.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Park details for Court from the API" }).getAttribute("href")).toBe(court.sourceUrl);
});

it("finds abbreviated street addresses when the query spells out the suffix", async () => {
  render(<PublicCourts />);
  await userEvent.click(screen.getByRole("button", { name: "List" }));
  await userEvent.type(screen.getByRole("searchbox"), "95th Street");
  expect(screen.getByRole("link", { name: "Park details for Abbott Tennis Court" })).toBeTruthy();
});

it("lists every active API city and replaces its map pins when the city changes", async () => {
  const cities = [
    { citySlug: "chicago", city: "Chicago", cityStatus: "active" },
    { citySlug: "seattle", city: "Seattle", cityStatus: "active" },
    { citySlug: "new-york-city", city: "New York City", cityStatus: "active" },
    { citySlug: "boston", city: "Boston", cityStatus: "coming_soon" },
  ];
  const fetchCourts = vi.fn(async (path: string) => {
    if (path.endsWith("/cities")) return Response.json({ items: cities, nextCursor: null });
    const slug = new URL(path, "https://example.test").searchParams.get("city");
    if (slug === "new-york-city") return new Response(null, { status: 503 });
    const seattle = slug === "seattle";
    return Response.json({ items: [{
      id: seattle ? "seattle-court" : "chicago-court", parkName: seattle ? "Seattle Tennis Courts" : "Chicago Tennis Courts",
      lat: seattle ? 47.6 : 41.9, lng: seattle ? -122.3 : -87.6, courtCount: 2,
      verifiedAt: "2026-12-30T12:00:00Z", sourceUrl: "https://example.test/court",
    }], nextCursor: null });
  });
  vi.stubGlobal("fetch", fetchCourts);
  const user = userEvent.setup();
  render(<PublicCourts />);
  expect(await screen.findByRole("button", { name: "Chicago Tennis Courts" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "Boston — Coming soon" })).toHaveProperty("disabled", true);
  expect(screen.queryByRole("option", { name: "San Francisco — Coming soon" })).toBeNull();

  await user.selectOptions(screen.getByLabelText("City"), "seattle");
  expect(fetchCourts).toHaveBeenCalledWith("/api/v1/public-courts?city=seattle", expect.anything());
  expect(screen.getByRole("heading", { name: "Seattle Public Courts" })).toBeTruthy();
  expect(await screen.findByRole("button", { name: "Seattle Tennis Courts" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Map of Seattle public tennis courts" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Chicago Tennis Courts" })).toBeNull();

  await user.selectOptions(screen.getByLabelText("City"), "new-york-city");
  expect(fetchCourts).toHaveBeenCalledWith("/api/v1/public-courts?city=new-york-city", expect.anything());
  expect(await screen.findByText("Court listings for New York City are unavailable right now.")).toBeTruthy();
  expect(screen.queryByRole("region", { name: /^Map of / })).toBeNull();
  await user.click(screen.getByRole("button", { name: "List" }));
  expect(screen.queryByRole("list", { name: /public court locations/ })).toBeNull();
  expect(screen.queryByText(/Showing the official Chicago Park District directory snapshot/)).toBeNull();
});

it("finds a court by its full displayed address", async () => {
  const user = userEvent.setup();
  render(<PublicCourts />);
  await user.click(screen.getByRole("button", { name: "List" }));
  const address = screen.getByText("49 E. 95th St., Chicago, 60619").textContent!;
  await user.click(screen.getByRole("searchbox"));
  await user.paste(address);
  expect(screen.getByRole("link", { name: "Park details for Abbott Tennis Court" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("1 court location");
  await user.click(screen.getByRole("button", { name: "Map" }));
  const map = screen.getByRole("region", { name: "Map of Chicago public tennis courts" });
  await waitFor(() => expect(Array.from(map.querySelectorAll(".cs-court-pin"), (pin) => pin.getAttribute("title")))
    .toEqual(["Abbott Tennis Court"]));
});

it("matches a ZIP on its own without combining terms from different fields", async () => {
  render(<PublicCourts />);
  await userEvent.click(screen.getByRole("button", { name: "List" }));
  const search = screen.getByRole("searchbox");
  const grandCrossing = { name: "Park details for Grand Crossing Tennis Court" };
  await userEvent.type(search, "60619");
  expect(screen.getByRole("link", grandCrossing)).toBeTruthy();
  await userEvent.clear(search);
  await userEvent.type(search, "Grand Ave");
  expect(screen.queryByRole("link", grandCrossing)).toBeNull();
});

it("focuses keyboard-opened court details and returns focus when they close", async () => {
  const user = userEvent.setup();
  render(<PublicCourts />);
  await user.type(screen.getByRole("searchbox"), "Abbott");
  const pin = await screen.findByRole("button", { name: "Abbott Tennis Court" });
  expect(pin.style.width).toBe("44px");
  expect(pin.style.height).toBe("44px");
  pin.focus();
  await user.keyboard("{Enter}");
  const heading = screen.getByRole("heading", { name: "Abbott Tennis Court" });
  expect(document.activeElement).toBe(heading);
  expect(screen.getByRole("link", { name: "Park details for Abbott Tennis Court" })).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("heading", { name: "Abbott Tennis Court" })).toBeNull();
  expect(document.activeElement).toBe(pin);
  await user.keyboard(" ");
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Abbott Tennis Court" }));
  await user.click(screen.getByRole("button", { name: "Close popup" }));
  expect(document.activeElement).toBe(pin);
});

it("only loads tiles in Map view and returns to the filtered list on tile error", async () => {
  const user = userEvent.setup();
  render(<PublicCourts />);
  expect(screen.getByRole("button", { name: "Map", pressed: true })).toBeTruthy();
  expect(screen.getByRole("link", { name: "OpenStreetMap Foundation Privacy Policy" }).getAttribute("href"))
    .toBe("https://osmfoundation.org/wiki/Privacy_Policy");
  for (const name of ["New York City", "San Francisco", "US nationwide"]) {
    expect(await screen.findByRole("option", { name: `${name} — Coming soon` })).toHaveProperty("disabled", true);
  }
  await user.click(screen.getByRole("button", { name: "List" }));
  expect(screen.queryByRole("region", { name: "Map of Chicago public tennis courts" })).toBeNull();
  expect(screen.queryByRole("link", { name: "OpenStreetMap Foundation Privacy Policy" })).toBeNull();
  await user.type(screen.getByRole("searchbox"), "Abbott");
  await user.click(screen.getByRole("button", { name: "Map" }));
  const map = screen.getByRole("region", { name: "Map of Chicago public tennis courts" });
  await waitFor(() => expect(map.querySelector(".leaflet-tile")).not.toBeNull());
  fireEvent.error(map.querySelector(".leaflet-tile")!);
  expect(screen.getByRole("alert").textContent).toContain("Map unavailable");
  expect(screen.getByRole("button", { name: "List", pressed: true })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Park details for Abbott Tennis Court" })).toBeTruthy();
});
