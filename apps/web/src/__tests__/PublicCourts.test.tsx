import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { PublicCourts } from "@/components/PublicCourts";
import snapshot from "@/lib/chicago-public-courts.json";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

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
