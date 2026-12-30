import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { PublicCourts } from "@/components/PublicCourts";
import snapshot from "@/lib/chicago-public-courts.json";

afterEach(cleanup);

it("includes only unique tennis facility coordinates in the official snapshot", () => {
  expect(snapshot).toHaveLength(127);
  expect(new Set(snapshot.map(({ latitude, longitude }) => `${latitude},${longitude}`)).size).toBe(snapshot.length);
  expect(snapshot.every(({ name }) => /tennis/i.test(name))).toBe(true);
});

it("finds real Chicago park courts and does not present live activity as available", async () => {
  render(<PublicCourts />);
  await userEvent.type(screen.getByRole("searchbox", { name: "Find a court" }), "abbott");
  expect(screen.getByRole("link", { name: "Park details for Abbott Tennis Court" }).getAttribute("href"))
    .toBe("https://www.chicagoparkdistrict.com/parks-facilities/abbott-tennis-court");
  expect(screen.queryByRole("link", { name: "Park details for Ada Tennis Court" })).toBeNull();
  expect(screen.getByText(/Live conditions and player check-ins aren’t available yet/)).toBeTruthy();
  expect(screen.getByText(/Court counts, surfaces, and capacity limits aren’t listed/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Public court matchmaking" })).toBeTruthy();
  expect(screen.getByText(/similar playstyle and UTR or Courtside Elo isn’t available yet/)).toBeTruthy();
  await userEvent.type(screen.getByRole("searchbox"), " no-result");
  expect(screen.getByRole("status").textContent).toBe("No courts match your search.");
});

it("finds abbreviated street addresses when the query spells out the suffix", async () => {
  render(<PublicCourts />);
  await userEvent.type(screen.getByRole("searchbox"), "95th Street");
  expect(screen.getByRole("link", { name: "Park details for Abbott Tennis Court" })).toBeTruthy();
});

it("finds a court by its full displayed address", async () => {
  const user = userEvent.setup();
  render(<PublicCourts />);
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
  const search = screen.getByRole("searchbox");
  const grandCrossing = { name: "Park details for Grand Crossing Tennis Court" };
  await userEvent.type(search, "60619");
  expect(screen.getByRole("link", grandCrossing)).toBeTruthy();
  await userEvent.clear(search);
  await userEvent.type(search, "Grand Ave");
  expect(screen.queryByRole("link", grandCrossing)).toBeNull();
});

it("focuses a keyboard-opened map popup and returns focus when it closes", async () => {
  const user = userEvent.setup();
  render(<PublicCourts />);
  await user.type(screen.getByRole("searchbox"), "Abbott");
  await user.click(screen.getByRole("button", { name: "Map" }));
  const pin = await screen.findByRole("button", { name: "Abbott Tennis Court" });
  expect(pin.style.width).toBe("44px");
  expect(pin.style.height).toBe("44px");
  pin.focus();
  await user.keyboard("{Enter}");
  const link = screen.getByRole("link", { name: /^Abbott Tennis Court$/ });
  expect(document.activeElement).toBe(link);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("link", { name: /^Abbott Tennis Court$/ })).toBeNull();
  expect(document.activeElement).toBe(pin);
  await user.keyboard(" ");
  expect(document.activeElement).toBe(screen.getByRole("link", { name: /^Abbott Tennis Court$/ }));
  await user.click(screen.getByRole("button", { name: "Close popup" }));
  expect(document.activeElement).toBe(pin);
});

it("only loads tiles in Map view and returns to the filtered list on tile error", async () => {
  const user = userEvent.setup();
  render(<PublicCourts />);
  expect(screen.queryByRole("region", { name: "Map of Chicago public tennis courts" })).toBeNull();
  await user.type(screen.getByRole("searchbox"), "Abbott");
  await user.click(screen.getByRole("button", { name: "Map" }));
  const map = screen.getByRole("region", { name: "Map of Chicago public tennis courts" });
  await waitFor(() => expect(map.querySelector(".leaflet-tile")).not.toBeNull());
  fireEvent.error(map.querySelector(".leaflet-tile")!);
  expect(screen.getByRole("alert").textContent).toContain("Map unavailable");
  expect(screen.getByRole("button", { name: "List", pressed: true })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Park details for Abbott Tennis Court" })).toBeTruthy();
});
