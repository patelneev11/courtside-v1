import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { webcrypto } from "node:crypto";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppNav, AppShell } from "@/components/AppShell";
import { Analytics } from "@/components/Analytics";
import { Book } from "@/components/Book";
import { BookingJourney } from "@/components/BookingJourney";
import { Bookings } from "@/components/Bookings";
import { Classes } from "@/components/Classes";
import { CoachDashboard } from "@/components/CoachDashboard";
import { CoachDetails, CoachDirectory } from "@/components/Coaches";
import { Courts } from "@/components/Courts";
import { money } from "@/components/Phase2";
import { Profile } from "@/components/Profile";
import { CoachCard, PlayerCard } from "@/components/ProfileCards";
import { TennisBag } from "@/components/TennisBag";
import type { Account, Booking, Club, CoachProfile, CourtSlot, PlayerProfile } from "@/lib/api";

const route = vi.hoisted(() => ({ path: "/book", router: { replace: vi.fn() } }));
vi.mock("next/navigation", () => ({ usePathname: () => route.path, useRouter: () => route.router }));
vi.mock("next/script", async () => {
  const { useEffect } = await import("react");
  return { default: function Script({ onReady }: { onReady: () => void }) {
    useEffect(() => { onReady(); }, [onReady]);
    return null;
  } };
});

const startsAt = "2099-07-16T14:00:00Z";
const endsAt = "2099-07-16T15:00:00Z";
const timestamps = { createdAt: startsAt, updatedAt: startsAt };
const account: Account = {
  id: "account", email: "coach@example.test", name: "Ace", roles: ["player", "coach"],
  emailVerified: null, isMinor: false, image: null, ...timestamps,
};

it("collapses the desktop sidebar and switches the product theme without hiding navigation from assistive technology", async () => {
  sessionStorage.removeItem("courtside:product-theme");
  backend({ "/me": () => account });
  const view = render(<AppShell><h1>Demo page</h1></AppShell>);
  const nav = await screen.findByRole("navigation", { name: "Main navigation" });
  await userEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
  expect(view.container.querySelector("[data-sidebar-collapsed]")?.getAttribute("data-sidebar-collapsed")).toBe("true");
  expect(within(nav).getByRole("link", { name: "Analytics" })).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Switch day or night session" }));
  expect(view.container.querySelector("[data-theme]")?.getAttribute("data-theme")).toBe("night");
  await userEvent.click(screen.getByRole("button", { name: "Switch day or night session" }));
  expect(view.container.querySelector("[data-theme]")?.getAttribute("data-theme")).toBe("day");
  sessionStorage.removeItem("courtside:product-theme");
});

it("shows only recorded analytics and explains unavailable ratings", async () => {
  backend({ "/me": () => account,
    "/sessions": () => page({ id: "session", startsAt, endsAt, distanceMeters: null, caloriesBurned: null, createdAt: startsAt }) });
  render(<AppShell><Analytics /></AppShell>);
  expect(await screen.findByRole("heading", { name: "Analytics" })).toBeTruthy();
  expect(await screen.findByText("60 min")).toBeTruthy();
  expect(await screen.findByText("Your rating is unavailable.")).toBeTruthy();
  expect(screen.queryByText("No sessions logged yet.")).toBeNull();
});

it("groups secondary destinations under More in the compact player navigation", async () => {
  const user = userEvent.setup();
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  try {
    render(<AppNav account={{ ...account, roles: ["player"] }} />);
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(nav.querySelectorAll(":scope > ul > li")).toHaveLength(5);
    expect(within(nav).getByRole("link", { name: "Play" }).getAttribute("href")).toBe("/play?tab=leagues");
    expect(within(nav).getByRole("link", { name: "Courts" }).getAttribute("href")).toBe("/public-courts");
    const more = within(nav).getByText("More");
    await user.click(more);
    const challenges = within(nav).getByRole("link", { name: "Challenges" });
    expect(challenges.getAttribute("href")).toBe("/play?tab=challenges");
    challenges.focus();
    await user.keyboard("{Escape}");
    expect(more.closest("details")?.open).toBe(false);
    expect(document.activeElement).toBe(more);
  } finally {
    vi.unstubAllGlobals();
  }
});
const player: PlayerProfile = {
  userId: account.id, displayName: "Ace", selfReportedUtr: 3.4, selfReportedNtrp: null, backhandStyle: null,
  dominantHand: "right", preferredSurface: "hard", homeCity: "Austin", homeState: "TX", homeZip: null,
  homeRadiusMiles: 15, courtsideRating: 1500, ratingConfidence: "provisional", subscriptionTier: "qualis", ...timestamps,
};
const coach: CoachProfile = {
  userId: account.id, displayName: "Ace Coach", bio: "Coach bio", playingBackground: "College tennis",
  certifications: ["PTR"], hourlyRateCents: 6000, homeCity: "Austin", homeState: "TX", isPublic: true,
  stripeConnectAccountId: null, subscriptionTier: "starter_coach", ...timestamps,
};
const club: Club = {
  id: "club", name: "Metro Tennis", city: "Austin", state: "TX", timezone: "UTC", bookingMode: "integrated",
  capabilities: { supportsHold: true, supportsCancel: true, supportsWebhooks: false }, externalBookingUrl: null,
};
const slot: CourtSlot = { slotRef: "slot", courtName: "Court 3", startsAt, endsAt, timezone: "UTC", priceCents: 2400, currency: "USD" };
const booking: Booking = {
  id: "booking", item: { kind: "court", clubId: club.id, slotRef: slot.slotRef },
  status: "confirmed", startsAt, endsAt, timezone: "UTC",
  pricing: { currency: "USD", subtotalCents: 2400, feeCents: 350, totalCents: 2750 },
  paymentState: "succeeded", failureReason: null, retryable: false, paymentAction: null, ...timestamps,
};

const page = <T,>(...items: T[]) => ({ items, nextCursor: null });
const fail = (code: string, status: number) => Response.json({ error: { code } }, { status });
type Routes = Record<string, (init?: RequestInit) => unknown>;
function backend(routes: Routes) {
  const mock = vi.fn(async (input: string, init?: RequestInit) => {
    const path = input.replace("/api/v1", "").split("?")[0];
    const method = init?.method ?? "GET";
    const route = routes[`${method} ${path}`] ?? routes[path];
    const payload = route ? route(init) : path === "/auth/session" ? { csrfToken: "session-csrf" } : fail("NOT_MOCKED", 500);
    return payload instanceof Response ? payload : Response.json(payload);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

beforeEach(() => {
  route.path = "/book";
  vi.stubGlobal("crypto", webcrypto);
  Object.assign(HTMLDialogElement.prototype, {
    close(this: HTMLDialogElement) { this.removeAttribute("open"); },
    showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); },
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  route.router.replace.mockClear();
  localStorage.clear();
  sessionStorage.clear();
});

it.each([
  [2750, "USD", "$27.50"],
  [2750, "JPY", "¥2,750"],
  [2750, "KWD", "KWD\u00a02.750"],
])("formats %d minor units in %s", (amount, currency, formatted) => {
  expect(money(amount, currency)).toBe(formatted);
});

it("waits for session, exposes one active navigation item and moves between Book tabs with arrow keys", async () => {
  route.path = "/book";
  backend({ "/me": () => account, "/profiles/player/me": () => player, "/clubs": () => page(), "/coaches": () => page() });
  render(<AppShell><Book /></AppShell>);
  expect(screen.getByText("Checking your session…")).toBeTruthy();
  expect(screen.queryByRole("navigation")).toBeNull();
  const nav = await screen.findByRole("navigation", { name: "Main navigation" });
  expect(within(nav).getAllByRole("link")).toHaveLength(9);
  expect(within(nav).getByRole("link", { name: "Coach Dashboard" })).toBeTruthy();
  expect(within(nav).getByRole("link", { name: "Book", current: "page" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Chicago public courts" }).getAttribute("href")).toBe("/public-courts");
  expect(screen.getByRole("main")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Skip to content" }).getAttribute("href")).toBe("#app-content");
  const tab = screen.getByRole("tab", { name: "Courts" });
  tab.focus();
  await userEvent.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Coaches", selected: true }));
  expect(await screen.findByText("No coaches nearby yet. Try another city.")).toBeTruthy();
});

it("redirects an expired session without mounting protected content", async () => {
  backend({ "/me": () => fail("UNAUTHENTICATED", 401) });
  render(<AppShell><p>Protected text</p></AppShell>);
  await waitFor(() => expect(route.router.replace).toHaveBeenCalledWith("/sign-in"));
  expect(screen.queryByText("Protected text")).toBeNull();
});

it("finds an integrated court and uses the server total; link-only clubs open outside Courtside", async () => {
  const fetch = backend({
    "/clubs": () => page(club, { ...club, id: "external", name: "Parkside", bookingMode: "external_link", externalBookingUrl: "https://club.example/" }),
    "/clubs/club/availability": () => page(slot),
    "POST /bookings": () => ({ ...booking, status: "pending", paymentState: "requires_action", paymentAction: { clientSecret: "intent_secret_test" } }),
    "/me/entitlements": () => ({ playerMembership: { tier: "qualis" }, coachMembership: null, grantedEntitlements: [] }),
    "/bookings/booking": () => booking,
  });
  render(<Courts city="Austin" />);
  const link = await screen.findByRole("link", { name: "Book on Parkside site" });
  expect(link.getAttribute("target")).toBe("_blank");
  expect(screen.getByText("Books on club site")).toBeTruthy();
  expect(fetch.mock.calls.some(([url]) => url.includes("/clubs/external/availability"))).toBe(false);
  await userEvent.click(await screen.findByRole("button", { name: /\$24\.00, Court 3, Metro Tennis/ }));
  await userEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
  expect(await screen.findByRole("heading", { name: "Review and pay" })).toBeTruthy();
  expect(screen.getByText("$27.50")).toBeTruthy();
  expect(await screen.findByText("Booking fees (Qualis)")).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Check status" }));
  expect(await screen.findByRole("heading", { name: "Confirmed" })).toBe(document.activeElement);
  expect(screen.getByRole("link", { name: "View my bookings" }).getAttribute("href")).toBe("/bookings");
  await userEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.getByRole("button", { name: "Search courts" })).toBeTruthy();
});

it("uses the accessible Grand Slam lock when the server denies access, with no payment", async () => {
  const fetch = backend({
    "/clubs": () => page(club), "/clubs/club/availability": () => page(slot),
    "POST /bookings": () => fail("ENTITLEMENT_REQUIRED", 403),
  });
  render(<Courts city="Austin" />);
  expect(await screen.findByText("1 club found")).toBeTruthy();
  await userEvent.click(await screen.findByRole("button", { name: /Court 3, Metro Tennis/ }));
  await userEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
  expect(await screen.findByRole("group", { name: /locked, Grand Slam priority/ })).toBeTruthy();
  expect(screen.getByRole("link", { name: "View current plan" }).getAttribute("href")).toBe("/profile#membership");
  expect(screen.queryByRole("button", { name: /pay/i })).toBeNull();
  expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

it("keeps the other clubs visible if one club's live inventory fails", async () => {
  backend({
    "/clubs": () => page(club, { ...club, id: "next", name: "Independent Tennis" }),
    "/clubs/club/availability": () => fail("BOOKING_PROVIDER_UNAVAILABLE", 503), "/clubs/next/availability": () => page(),
  });
  render(<Courts city="Austin" />);
  expect(await screen.findByText("Live times unavailable for Metro Tennis.")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Independent Tennis" })).toBeTruthy();
  expect(await screen.findByText("No times available for these filters.")).toBeTruthy();
});

it("refreshes court availability immediately after a slot conflict", async () => {
  const availability = vi.fn().mockReturnValueOnce(page(slot)).mockReturnValueOnce(page());
  backend({
    "/clubs": () => page(club), "/clubs/club/availability": availability,
    "POST /bookings": () => fail("BOOKING_CONFLICT", 409),
  });
  render(<Courts city="Austin" />);
  await userEvent.click(await screen.findByRole("button", { name: /Court 3, Metro Tennis/ }));
  await userEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
  await screen.findByText("That time is no longer available. Choose another.");
  await userEvent.click(screen.getByRole("button", { name: "Change" }));
  expect(await screen.findByText("No times available for these filters.")).toBeTruthy();
  expect(availability).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", { name: /Court 3, Metro Tennis/ })).toBeNull();
});

it("shows published coach rates without filtering by price", async () => {
  backend({ "/coaches": () => page(coach) });
  render(<CoachDirectory standalone />);
  const card = await screen.findByRole("link", { name: /Ace Coach.*From \$60\.00\s*\/hr/ });
  expect(screen.getByText("1 coach found")).toBeTruthy();
  expect(within(card).getByRole("heading", { name: "Ace Coach", level: 2 })).toBeTruthy();
  expect(within(card).getByText("PTR")).toBeTruthy();
  expect(screen.queryByLabelText("Price range")).toBeNull();
});

it("submits independent coach filters and restores the submitted values on return", async () => {
  const fetch = backend({ "/coaches": () => page(coach), "/coaches/account": () => coach,
    "/coaches/account/availability": () => ({ ...page(), timezone: "UTC" }) });
  const directory = render(<CoachDirectory standalone />);
  await userEvent.type(screen.getByLabelText("State"), "TX");
  await userEvent.click(screen.getByRole("button", { name: "Search coaches" }));
  await waitFor(() => expect(fetch.mock.calls.at(-1)?.[0]).toBe("/api/v1/coaches?state=TX"));
  await userEvent.type(screen.getByLabelText("City"), "Austin");
  await userEvent.click(screen.getByRole("button", { name: "Search coaches" }));
  expect((await screen.findByRole("link", { name: /Ace Coach/ })).getAttribute("href")).toBe("/coaches/account?city=Austin&state=TX");
  directory.unmount();
  const details = render(<CoachDetails id={coach.userId} filters={{ city: "Austin", state: "TX" }} />);
  await screen.findByText("No lesson times open. Check back later.");
  expect(screen.getByRole("link", { name: "Back to coaches" }).getAttribute("href")).toBe("/book?tab=coaches&city=Austin&state=TX");
  details.unmount();
  render(<Book initialTab="Coaches" coachFilters={{ city: "Austin", state: "TX" }} />);
  expect(screen.getByLabelText<HTMLInputElement>("City").value).toBe("Austin");
  expect(screen.getByLabelText<HTMLInputElement>("State").value).toBe("TX");
  await waitFor(() => expect(fetch.mock.calls.at(-1)?.[0]).toBe("/api/v1/coaches?city=Austin&state=TX"));
});

it("trims pasted class codes without changing their case and rotates the key after a definitive refusal", async () => {
  const fetch = backend({ "/classes": () => page(), "/bookings": () => page(), "POST /classes/join-by-code": () => fail("CLASS_CODE_NOT_FOUND", 404) });
  render(<Classes />);
  expect(await screen.findByText("You haven’t joined a class. Enter the code from your coach.")).toBeTruthy();
  const user = userEvent.setup();
  const field = screen.getByLabelText("Class code");
  expect(field.getAttribute("autocapitalize")).toBe("none");
  await user.click(field);
  await user.paste(" aCe  ");
  await userEvent.click(screen.getByRole("button", { name: "Find class" }));
  expect(await screen.findByText("That code didn’t match a class. Check it and try again.")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Find class" }));
  await waitFor(() => expect(fetch.mock.calls.filter(([url]) => url.endsWith("/classes/join-by-code"))).toHaveLength(2));
  const calls = fetch.mock.calls.filter(([url]) => url.endsWith("/classes/join-by-code"));
  expect(calls[0][1]?.body).toBe(JSON.stringify({ code: "aCe" }));
  const keys = fetch.mock.calls.filter(([url]) => url.endsWith("/classes/join-by-code"))
    .map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"));
  expect(keys[1]).not.toBe(keys[0]);
});

it.each(["failed", "pending"] as const)("starts a fresh class join after a %s booking fails", async (status) => {
  const joined: Booking = { ...booking, item: { kind: "class", classId: "class" }, status, paymentState: "failed" };
  const join = vi.fn().mockReturnValueOnce(joined).mockReturnValueOnce({
    ...joined, status: "confirmed", paymentState: "not_required", pricing: { currency: "USD", subtotalCents: 0, feeCents: 0, totalCents: 0 },
  });
  const fetch = backend({
    "/classes": () => page(), "/bookings": () => page(), "POST /classes/join-by-code": join,
    "/bookings/booking": () => ({ ...joined, status: "failed" }),
  });
  render(<Classes />);
  await userEvent.type(screen.getByLabelText("Class code"), "aCe");
  await userEvent.click(screen.getByRole("button", { name: "Find class" }));
  if (status === "pending") await userEvent.click(await screen.findByRole("button", { name: "Check status" }));
  expect(await screen.findByRole("heading", { name: "Failed" })).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Back to classes" }));
  await userEvent.click(screen.getByRole("button", { name: "Find class" }));
  expect(await screen.findByRole("heading", { name: "Confirmed" })).toBe(document.activeElement);
  expect(screen.queryByText("Total")).toBeNull();
  expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
  const keys = fetch.mock.calls.filter(([url]) => url.endsWith("/classes/join-by-code"))
    .map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"));
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBeTruthy();
  expect(keys[1]).not.toBe(keys[0]);
});

it("opens a named cancellation dialog and uses the server's cancellation-pending status", async () => {
  backend({
    "/bookings": () => page(booking), "/bookings/booking": () => booking,
    "/clubs": () => page(club),
    "POST /bookings/booking/cancel": () => ({ ...booking, status: "cancellation_pending" }),
  });
  render(<Bookings />);
  await userEvent.click(await screen.findByRole("button", { name: "View booking" }));
  await userEvent.click(await screen.findByRole("button", { name: "Cancel booking" }));
  const dialog = screen.getByRole("dialog", { name: "Cancel this booking?" });
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Keep booking" }));
  await userEvent.click(within(dialog).getByRole("button", { name: "Cancel booking" }));
  expect(await screen.findByRole("heading", { name: "Cancellation pending" })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("does not claim cancellation succeeded after a policy refusal", async () => {
  backend({ "/bookings/booking": () => booking, "/clubs": () => page(club), "POST /bookings/booking/cancel": () => fail("CANCELLATION_NOT_ALLOWED", 409) });
  render(<Bookings initialId="booking" />);
  await userEvent.click(await screen.findByRole("button", { name: "Cancel booking" }));
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel booking" }));
  expect(await screen.findByText("The booking provider doesn’t allow this cancellation.")).toBeTruthy();
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Keep booking" }));
  expect(screen.getByRole("heading", { name: "Confirmed" })).toBeTruthy();
});

it("browses unfiltered courts and submits independent city and state filters", async () => {
  const fetch = backend({ "/clubs": () => page() });
  render(<Courts />);
  await screen.findByText("No courts match. Try another city or date.");
  expect(fetch.mock.calls[0][0]).toBe("/api/v1/clubs");
  await userEvent.type(screen.getByLabelText("State"), "TX");
  await userEvent.click(screen.getByRole("button", { name: "Search courts" }));
  await waitFor(() => expect(fetch.mock.calls.at(-1)?.[0]).toBe("/api/v1/clubs?state=TX"));
  await userEvent.type(screen.getByLabelText("City"), "Austin");
  await userEvent.click(screen.getByRole("button", { name: "Search courts" }));
  await waitFor(() => expect(fetch.mock.calls.at(-1)?.[0]).toBe("/api/v1/clubs?city=Austin&state=TX"));
});

it("links coach detail back to the Coaches tab and exposes the selected lesson slot", async () => {
  backend({ "/coaches/account": () => coach,
    "/coaches/account/availability": () => ({ ...page({ ...slot, durationMinutes: 60, bookable: true }), timezone: "UTC" }) });
  const view = render(<CoachDetails id="account" />);
  expect(screen.getByRole("link", { name: "Back to coaches" }).getAttribute("href")).toBe("/book?tab=coaches");
  const lesson = await screen.findByRole("button", { name: /2:00 PM,.*60 minutes/, pressed: false });
  await userEvent.click(lesson);
  expect(screen.getByRole("button", { name: /2:00 PM,.*60 minutes/, pressed: true })).toBe(lesson);
  await userEvent.click(screen.getByRole("button", { name: "Book lesson" }));
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Lesson with Ace Coach" }));
  view.unmount();
  backend({ "/coaches": () => page() });
  render(<Book initialTab="Coaches" />);
  expect(screen.getByRole("tab", { name: "Coaches", selected: true })).toBeTruthy();
});

it("does not show or load the Coach Dashboard for a player even if a coach profile exists", async () => {
  const fetch = backend({ "/me": () => ({ ...account, roles: ["player"] }), "/profiles/coach/me": () => coach });
  render(<AppShell><CoachDashboard /></AppShell>);
  const nav = await screen.findByRole("navigation");
  await screen.findByRole("heading", { name: "Coach access" });
  expect(within(nav).getAllByRole("link").map((link) => link.textContent)).toEqual(["Home", "Book", "Public Courts", "Challenges", "AI Coach", "Analytics", "Feed", "Profile"]);
  expect(fetch.mock.calls.some(([url]) => url.endsWith("/profiles/coach/me"))).toBe(false);
  expect(fetch.mock.calls.some(([url]) => url.endsWith("/classes"))).toBe(false);
});

it("shows only the coach's own classes across the public schedule pages and can retry an error", async () => {
  const upcoming = { id: "class", coachUserId: account.id, name: "My clinic", startsAt: slot.startsAt,
    endsAt: slot.endsAt, priceCents: 0, currency: "USD", timezone: "UTC" };
  const list = vi.fn().mockReturnValueOnce(fail("SERVICE_UNAVAILABLE", 503))
    .mockReturnValueOnce({ items: [{ ...upcoming, id: "other", coachUserId: "other", name: "Other clinic" }], nextCursor: "more" })
    .mockReturnValueOnce(page(upcoming));
  const fetch = backend({ "/me": () => account, "/profiles/coach/me": () => fail("PROFILE_NOT_FOUND", 404), "/classes": list });
  render(<AppShell><CoachDashboard /></AppShell>);
  expect(await screen.findByText("We couldn’t load your public classes. Try again.")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("heading", { name: "My clinic" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Public classes" })).toBeTruthy();
  expect(screen.queryByText("Other clinic")).toBeNull();
  expect(list).toHaveBeenCalledTimes(3);
  expect(fetch.mock.calls.some(([url]) => url === "/api/v1/classes?cursor=more")).toBe(true);
});

it("blocks new bookings during an ambiguous write and reads live status on replay across remounts", async () => {
  const create = vi.fn().mockImplementationOnce(() => { throw new TypeError("Network failure"); }).mockReturnValueOnce(booking);
  const read = vi.fn(() => ({ ...booking, status: "cancelled" }));
  const external: Club = { ...club, id: "external", name: "External Tennis", bookingMode: "external_link", externalBookingUrl: "https://example.com/book" };
  const fetch = backend({ "/clubs": () => page(club, external), "/clubs/club/availability": () => page(slot, { ...slot, slotRef: "other", courtName: "Court 4" }),
    "POST /bookings": create, "/bookings/booking": read,
    "/classes": () => page(), "/bookings": () => page() });
  const view = render(<Courts />);
  await userEvent.click(await screen.findByRole("button", { name: /Court 3, Metro Tennis/ }));
  await userEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
  await screen.findByText(/Retry this attempt/);
  const stored = sessionStorage.getItem("courtside:attempts:")!;
  expect(JSON.parse(stored)[0]).toMatchObject({ key: expect.any(String), target: JSON.stringify(booking.item) });
  view.unmount();
  const classes = render(<Classes />);
  await userEvent.type(screen.getByLabelText("Class code"), "NewCode");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Find class" }).disabled).toBe(true);
  expect(sessionStorage.getItem("courtside:attempts:")).toBe(stored);
  classes.unmount();
  render(<Courts />);
  expect((await screen.findByRole<HTMLButtonElement>("button", { name: /Court 4, Metro Tennis/ })).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Book on External Tennis site" }).disabled).toBe(true);
  expect(screen.queryByRole("link", { name: "Book on External Tennis site" })).toBeNull();
  await userEvent.click(await screen.findByRole("button", { name: /Court 3, Metro Tennis/ }));
  expect(screen.getByRole("link", { name: "View my bookings" }).getAttribute("href")).toBe("/bookings");
  await userEvent.click(screen.getByRole("button", { name: "Retry booking attempt" }));
  await screen.findByRole("heading", { name: "Cancelled" });
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("heading", { name: "Confirmed" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Back to results" }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /Court 4, Metro Tennis/ }).disabled).toBe(false);
  expect(screen.getByRole("link", { name: "Book on External Tennis site" })).toBeTruthy();
  const keys = fetch.mock.calls.filter(([, init]) => init?.method === "POST").map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"));
  expect(keys).toEqual([JSON.parse(stored)[0].key, JSON.parse(stored)[0].key]);
});

it("replays from the recovery banner after the original court time disappears", async () => {
  const create = vi.fn().mockImplementationOnce(() => { throw new TypeError("Response lost"); }).mockReturnValue(booking);
  const availability = vi.fn().mockReturnValueOnce(page(slot)).mockReturnValue(page());
  const read = vi.fn().mockReturnValueOnce(fail("UNKNOWN", 503)).mockReturnValue({ ...booking, status: "cancelled" });
  const fetch = backend({ "/clubs": () => page(club), "/clubs/club/availability": availability,
    "POST /bookings": create, "/bookings/booking": read });
  const first = render(<Courts />);
  await userEvent.click(await screen.findByRole("button", { name: /Court 3, Metro Tennis/ }));
  await userEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
  await screen.findByText(/Retry this attempt/);
  const storageKey = "courtside:attempts:";
  const stored = sessionStorage.getItem(storageKey)!;
  first.unmount();

  render(<Courts />);
  await screen.findByText("No times available for these filters.");
  expect(screen.queryByRole("button", { name: /Court 3, Metro Tennis/ })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Retry booking attempt" }));
  await screen.findByText(/We couldn’t verify this booking/);
  expect(sessionStorage.getItem(storageKey)).toBe(stored);

  await userEvent.click(screen.getByRole("button", { name: "Retry booking attempt" }));
  expect((await screen.findByRole("link", { name: "Check booking status" })).getAttribute("href")).toBe("/bookings?booking=booking");
  expect(screen.queryByRole("button", { name: "Retry booking attempt" })).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
  expect(sessionStorage.getItem(storageKey)).toBe("[]");
  const writes = fetch.mock.calls.filter(([, init]) => init?.method === "POST").map(([, init]) => ({
    target: init?.body, key: new Headers(init?.headers).get("Idempotency-Key"),
  }));
  const [attempt] = JSON.parse(stored);
  expect(writes).toEqual(Array(3).fill({ target: attempt.target, key: attempt.key }));
});

it("retains a lesson replay key if the live status cannot be verified", async () => {
  const input = { kind: "lesson", coachUserId: coach.userId, startsAt, endsAt, slotRef: slot.slotRef } as const;
  const create = vi.fn().mockImplementationOnce(() => { throw new TypeError("Response lost"); }).mockReturnValue({ ...booking, item: input });
  const read = vi.fn(() => fail("UNKNOWN", 503));
  backend({ "POST /bookings": create, "/bookings/booking": read });
  render(<BookingJourney selection={{ ...slot, label: "Lesson", input }} onBack={vi.fn()} />);
  await userEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
  await screen.findByText(/Retry this attempt/);
  const saved = sessionStorage.getItem("courtside:attempts:");
  await userEvent.click(screen.getByRole("button", { name: "Retry booking attempt" }));
  await screen.findByText(/We couldn’t verify this booking/);
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("heading", { name: "Confirmed" })).toBeNull();
  expect(sessionStorage.getItem("courtside:attempts:")).toBe(saved);
});

it("allows replaying a class-code attempt after a 5xx response and remount", async () => {
  const join = vi.fn(() => fail("BOOKING_PROVIDER_UNAVAILABLE", 503));
  const fetch = backend({ "/classes": () => page(), "/bookings": () => page(), "POST /classes/join-by-code": join });
  const first = render(<Classes />);
  await userEvent.type(screen.getByLabelText("Class code"), "PrivateCode");
  await userEvent.click(screen.getByRole("button", { name: "Find class" }));
  await screen.findByText(/Retry this attempt/);
  const stored = sessionStorage.getItem("courtside:attempts:")!;
  expect(stored).not.toContain("PrivateCode");
  first.unmount();
  render(<Classes />);
  await userEvent.type(screen.getByLabelText("Class code"), "PrivateCode");
  await userEvent.click(screen.getByRole("button", { name: "Find class" }));
  await waitFor(() => expect(join).toHaveBeenCalledTimes(2));
  expect(sessionStorage.getItem("courtside:attempts:")).toBe(stored);
  const keys = fetch.mock.calls.filter(([, init]) => init?.method === "POST").map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"));
  expect(keys).toEqual([JSON.parse(stored)[0].key, JSON.parse(stored)[0].key]);
});

it.each(["cancelled", "unavailable"])("checks live status before showing a replayed class confirmation (%s)", async (outcome) => {
  const original = { ...booking, item: { kind: "class", classId: "class" } };
  const join = vi.fn().mockImplementationOnce(() => { throw new TypeError("Response lost"); }).mockReturnValue(original);
  const read = vi.fn(() => outcome === "cancelled" ? { ...original, status: "cancelled" } : fail("UNKNOWN", 503));
  backend({ "/classes": () => page(), "/bookings": () => page(), "POST /classes/join-by-code": join, "/bookings/booking": read });
  render(<Classes />);
  await userEvent.type(screen.getByLabelText("Class code"), "PrivateCode");
  await userEvent.click(screen.getByRole("button", { name: "Find class" }));
  await screen.findByText(/Retry this attempt/);
  const saved = sessionStorage.getItem("courtside:attempts:");
  await userEvent.click(screen.getByRole("button", { name: "Find class" }));
  if (outcome === "cancelled") {
    await screen.findByRole("heading", { name: "Cancelled" });
    expect(sessionStorage.getItem("courtside:attempts:")).toBe("[]");
  } else {
    await screen.findByText(/We couldn’t verify this class booking/);
    expect(sessionStorage.getItem("courtside:attempts:")).toBe(saved);
  }
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("heading", { name: "Confirmed" })).toBeNull();
});

it.each(["list", "detail"])("reconciles a lost reservation response from My bookings %s", async (source) => {
  const create = vi.fn(() => { throw new TypeError("Response lost"); });
  const matching: Booking = { ...booking, item: { slotRef: slot.slotRef, clubId: club.id, kind: "court" } };
  backend({ "/clubs": () => page(club), "/clubs/club/availability": () => page(slot), "POST /bookings": create,
    "/bookings": () => page(matching), "/bookings/booking": () => matching });
  const view = render(<Courts />);
  await userEvent.click(await screen.findByRole("button", { name: /Court 3, Metro Tennis/ }));
  await userEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
  await screen.findByText(/Retry this attempt/);
  view.unmount();
  const history = render(<Bookings initialId={source === "detail" ? matching.id : undefined} />);
  await waitFor(() => expect(sessionStorage.getItem("courtside:attempts:")).toBe("[]"));
  history.unmount();
  render(<Courts />);
  await userEvent.click(await screen.findByRole("button", { name: /Court 3, Metro Tennis/ }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Continue to payment" }).disabled).toBe(false);
});

it("ignores older and unrelated bookings, then associates a matching pending booking until it settles", async () => {
  const target = JSON.stringify(booking.item);
  const startedAt = Date.parse(booking.createdAt);
  const key = "courtside:attempts:";
  sessionStorage.setItem(key, JSON.stringify([{ target, key: "attempt", startedAt }]));
  const old = { ...booking, id: "old", createdAt: new Date(startedAt - 1000).toISOString() };
  const unrelated = { ...booking, id: "unrelated", item: { ...booking.item, slotRef: "another-slot" } };
  const pending = { ...booking, status: "pending" };
  const read = vi.fn().mockReturnValueOnce(pending).mockReturnValueOnce(booking);
  backend({ "/bookings": () => page(old, unrelated, pending), "/bookings/booking": read, "/clubs": () => page(club) });
  render(<Bookings />);
  await waitFor(() => expect(JSON.parse(sessionStorage.getItem(key)!)).toEqual([{ target, key: "attempt", startedAt, bookingId: booking.id }]));
  const pendingCard = screen.getByText(/· Pending/).closest(".cs-stack")!;
  await userEvent.click(within(pendingCard as HTMLElement).getByRole("button", { name: "View booking" }));
  await userEvent.click(await screen.findByRole("button", { name: "Check status" }));
  await waitFor(() => expect(sessionStorage.getItem(key)).toBe("[]"));
});

it("requires explicit confirmation to reconcile a settled class with a lost invitation response", async () => {
  const key = "courtside:attempts:";
  sessionStorage.setItem(key, JSON.stringify([{ target: "invitation:opaque", key: "attempt" }]));
  backend({ "/bookings/booking": () => ({ ...booking, item: { kind: "class", classId: "class" } }) });
  render(<Bookings initialId={booking.id} />);
  const confirm = await screen.findByRole("button", { name: "This is the class I tried to join" });
  expect(JSON.parse(sessionStorage.getItem(key)!)).toHaveLength(1);
  await userEvent.click(confirm);
  expect(sessionStorage.getItem(key)).toBe("[]");
});

it.each(["court", "class"])("does not record an attempt when the %s CSRF preflight fails", async (target) => {
  const fetch = backend({ "/auth/session": () => fail("UNKNOWN", 503), "/clubs": () => page(club),
    "/clubs/club/availability": () => page(slot), "/classes": () => page(), "/bookings": () => page() });
  if (target === "court") {
    render(<Courts />);
    await userEvent.click(await screen.findByRole("button", { name: /Court 3, Metro Tennis/ }));
    await userEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
    await screen.findByText("We couldn’t start your booking. Try again.");
  } else {
    render(<Classes />);
    await userEvent.type(screen.getByLabelText("Class code"), "aCe");
    await userEvent.click(screen.getByRole("button", { name: "Find class" }));
    await screen.findByText("We couldn’t find a class right now. Try again.");
  }
  expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
  expect(sessionStorage.getItem("courtside:attempts:")).toBeNull();
  expect(screen.queryByText(/Retry this attempt/)).toBeNull();
});

it("polls pending bookings and stops polling once they settle", async () => {
  vi.useFakeTimers();
  try {
    const read = vi.fn().mockReturnValueOnce({ ...booking, status: "pending", paymentState: "processing" }).mockReturnValue(booking);
    backend({ "/bookings/booking": read, "/clubs": () => page(club) });
    render(<Bookings initialId={booking.id} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole("heading", { name: "Confirming your booking" })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByRole("heading", { name: "Confirmed" })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(read).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it("enforces the class Retry-After cooldown across remounts without blocking other booking writes", async () => {
  const join = vi.fn(() => Response.json({ error: { code: "RATE_LIMITED" } }, { status: 429, headers: { "Retry-After": "5" } }));
  const create = vi.fn(() => booking);
  backend({ "/classes": () => page(), "/bookings": () => page(), "POST /classes/join-by-code": join,
    "/clubs": () => page(club), "/clubs/club/availability": () => page(slot), "POST /bookings": create });
  const view = render(<Classes />);
  await userEvent.type(screen.getByLabelText("Class code"), "aCe");
  await userEvent.click(screen.getByRole("button", { name: "Find class" }));
  expect((await screen.findByRole<HTMLButtonElement>("button", { name: /Try again in \d+s/ })).disabled).toBe(true);
  view.unmount();
  const courts = render(<Courts />);
  await userEvent.click(await screen.findByRole("button", { name: /Court 3, Metro Tennis/ }));
  await userEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
  await screen.findByRole("heading", { name: "Confirmed" });
  expect(create).toHaveBeenCalledTimes(1);
  courts.unmount();
  vi.useFakeTimers();
  try {
    render(<Classes />);
    fireEvent.change(screen.getByLabelText("Class code"), { target: { value: "aCe" } });
    const disabled = screen.getByRole<HTMLButtonElement>("button", { name: /Try again in \d+s/ });
    expect(disabled.disabled).toBe(true);
    fireEvent.submit(disabled.form!);
    expect(join).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Find class" }).disabled).toBe(false);
  } finally { vi.useRealTimers(); }
});

it("clears the class rate-limit alert and announces availability when the cooldown ends", async () => {
  backend({ "/classes": () => page(), "/bookings": () => page(), "POST /classes/join-by-code": () =>
    Response.json({ error: { code: "RATE_LIMITED" } }, { status: 429, headers: { "Retry-After": "5" } }),
  });
  render(<Classes />);
  await userEvent.type(screen.getByLabelText("Class code"), "aCe");
  await userEvent.click(screen.getByRole("button", { name: "Find class" }));
  await screen.findByText("Too many attempts. Try again in 5 seconds.");
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5000);
  try {
    expect((await screen.findByText("You can try joining a class again.")).getAttribute("role")).toBe("status");
    expect(screen.queryByText("Too many attempts. Try again in 5 seconds.")).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Find class" }).disabled).toBe(false);
  } finally { clock.mockRestore(); }
});

it.each([
  ["AGE_INELIGIBLE", 403, "We couldn’t verify your age for this class. Contact support to check your account."],
  ["MINOR_BOOKING_RESTRICTED", 403, "This class isn’t available to minors. Choose an activity that accepts your age group."],
  ["ROLE_INELIGIBLE", 403, "This account’s role can’t make this booking."],
  ["CLASS_FULL", 409, "This class is full."],
  ["BOOKING_UNAVAILABLE", 409, "This class no longer has a spot available."],
  ["RATE_LIMITED", 429, "Too many attempts. Try again in 30 seconds."],
])("distinguishes %s class refusals", async (code, status, message) => {
  backend({ "/classes": () => page(), "/bookings": () => page(), "POST /classes/join-by-code": () =>
    Response.json({ error: { code } }, { status, headers: { "Retry-After": "30" } }),
  });
  render(<Classes />);
  await userEvent.type(screen.getByLabelText("Class code"), "aCe");
  await userEvent.click(screen.getByRole("button", { name: "Find class" }));
  expect(await screen.findByText(message)).toBeTruthy();
  if (code === "AGE_INELIGIBLE" || code === "MINOR_BOOKING_RESTRICTED") {
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Can’t join this class" }).disabled).toBe(true);
    expect(screen.getByRole("link", { name: "Browse classes" }).getAttribute("href")).toBe("#nearby-classes");
    await userEvent.type(screen.getByLabelText("Class code"), "b");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Find class" }).disabled).toBe(false);
  }
});

it("hides cancellation when the club does not support it", async () => {
  const fetch = backend({ "/bookings/booking": () => booking,
    "/clubs": () => page({ ...club, capabilities: { ...club.capabilities, supportsCancel: false } }) });
  render(<Bookings initialId={booking.id} />);
  await screen.findByRole("heading", { name: "Confirmed" });
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/clubs", { cache: "no-store" }));
  expect(screen.queryByRole("button", { name: "Cancel booking" })).toBeNull();
});

it.each(["lesson", "class"] as const)("offers a route back after an age refusal for a listed %s", async (kind) => {
  backend({ "POST /bookings": () => fail(kind === "lesson" ? "AGE_INELIGIBLE" : "MINOR_BOOKING_RESTRICTED", 403) });
  const onBack = vi.fn();
  render(<BookingJourney selection={{ ...slot, label: "Session", input: kind === "lesson" ?
    { kind, coachUserId: coach.userId, startsAt, endsAt, slotRef: slot.slotRef } : { kind, classId: "class" } }}
    onBack={onBack} coachesHref="/book?tab=coaches&city=Austin" />);
  await userEvent.click(screen.getByRole("button", { name: kind === "lesson" ? "Continue to payment" : "Join class" }));
  if (kind === "lesson") {
    await screen.findByText(/couldn’t verify your age for this lesson/);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Can’t book this lesson" }).disabled).toBe(true);
    expect(screen.getByRole("link", { name: "Back to coaches" }).getAttribute("href")).toBe("/book?tab=coaches&city=Austin");
  } else {
    await screen.findByText(/This class isn’t available to minors/);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Can’t join this class" }).disabled).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Back to classes" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  }
});

it.each([false, true])("shows offline copy without recording or sending a booking (browser offline: %s)", async (offline) => {
  const fetch = backend({ "/clubs": () => page(club), "/clubs/club/availability": () => page(slot),
    "/auth/session": () => { throw new TypeError("Network failure"); } });
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(!offline);
  try {
    render(<Courts />);
    await userEvent.click(await screen.findByRole("button", { name: /Court 3, Metro Tennis/ }));
    await userEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
    await screen.findByText("You appear to be offline. Reconnect and try again. No booking was submitted.");
    expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    expect(fetch.mock.calls.some(([url]) => url.endsWith("/auth/session"))).toBe(!offline);
    expect(sessionStorage.getItem("courtside:attempts:")).toBeNull();
  } finally { online.mockRestore(); }
});

it("locks ambiguous cancellation, including after the dialog is closed", async () => {
  const cancel = vi.fn(() => fail("BOOKING_PROVIDER_UNAVAILABLE", 503));
  const read = vi.fn().mockReturnValueOnce(booking).mockReturnValue({ ...booking, status: "cancellation_pending" });
  backend({ "/bookings/booking": read, "/clubs": () => page(club), "POST /bookings/booking/cancel": cancel });
  render(<Bookings initialId={booking.id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Cancel booking" }));
  const dialog = within(screen.getByRole("dialog"));
  await userEvent.click(dialog.getByRole("button", { name: "Cancel booking" }));
  await dialog.findByText("Cancellation is being confirmed.");
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Cancel booking" }).disabled).toBe(true);
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Keep booking" }).disabled).toBe(true);
  await userEvent.click(dialog.getByRole("button", { name: "Check cancellation status" }));
  await userEvent.click(dialog.getByRole("button", { name: "Close dialog" }));
  expect(screen.queryByRole("button", { name: "Cancel booking" })).toBeNull();
  expect(cancel).toHaveBeenCalledTimes(1);
});

it.each([false, true])("recovers a lost cancellation across remounts (check active status first: %s)", async (checkFirst) => {
  const cancelled = { ...booking, status: "cancelled" };
  const cancel = vi.fn().mockImplementationOnce(() => { throw new TypeError("Request lost"); }).mockReturnValueOnce(cancelled);
  const read = vi.fn().mockReturnValueOnce(booking).mockReturnValueOnce(fail("UNKNOWN", 500)).mockReturnValue(booking);
  const fetch = backend({ "/bookings/booking": read, "/clubs": () => page(club), "POST /bookings/booking/cancel": cancel });
  const view = render(<Bookings initialId={booking.id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Cancel booking" }));
  const dialog = within(screen.getByRole("dialog"));
  await userEvent.click(dialog.getByRole("button", { name: "Cancel booking" }));
  await userEvent.click(await dialog.findByRole("button", { name: "Check cancellation status" }));
  await dialog.findByText("We couldn’t check your booking status. Try again.");
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Cancel booking" }).disabled).toBe(true);
  view.unmount();
  render(<Bookings initialId={booking.id} />);
  await screen.findByRole("heading", { name: "Confirmed" });
  expect(screen.queryByRole("button", { name: "Cancel booking" })).toBeNull();
  if (checkFirst) {
    await userEvent.click(await screen.findByRole("button", { name: "Check cancellation status" }));
    await screen.findByText("This booking is still active. You can try cancelling it again.");
    expect(sessionStorage.getItem("courtside:cancellation:booking:attempt")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Cancel booking" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel booking" }));
  } else {
    await userEvent.click(await screen.findByRole("button", { name: "Retry cancellation attempt" }));
  }
  await screen.findByRole("heading", { name: "Cancelled" });
  const keys = fetch.mock.calls.filter(([, init]) => init?.method === "POST")
    .map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"));
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect(sessionStorage.getItem("courtside:cancellation:booking:attempt")).toBeNull();
});

it.each([false, true])("preserves the cancellation key on a pre-POST session failure (replay: %s)", async (replay) => {
  const cancel = vi.fn(() => ({ ...booking, status: "cancelled" }));
  const session = vi.fn().mockReturnValueOnce(fail("UNAUTHENTICATED", 401)).mockReturnValue({ csrfToken: "session-csrf" });
  const fetch = backend({ "/auth/session": session, "/bookings/booking": () => booking, "/clubs": () => page(club),
    "POST /bookings/booking/cancel": cancel });
  const lock = "courtside:cancellation:booking";
  if (replay) {
    sessionStorage.setItem(lock, "locked");
    sessionStorage.setItem(`${lock}:attempt`, "original-cancellation-key");
  }
  render(<Bookings initialId={booking.id} />);
  if (!replay) await userEvent.click(await screen.findByRole("button", { name: "Cancel booking" }));
  const surface = replay ? screen : within(screen.getByRole("dialog"));
  const label = replay ? "Retry cancellation attempt" : "Cancel booking";
  await userEvent.click(await surface.findByRole("button", { name: label }));
  await surface.findByText("No new cancellation request was sent. Try again.");
  expect(cancel).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(lock)).toBe(replay ? "locked" : null);
  const key = sessionStorage.getItem(`${lock}:attempt`);
  expect(key).toBeTruthy();
  if (replay) expect(key).toBe("original-cancellation-key");

  await userEvent.click(surface.getByRole("button", { name: label }));
  await screen.findByRole("heading", { name: "Cancelled" });
  expect(cancel).toHaveBeenCalledTimes(1);
  const write = fetch.mock.calls.find(([, init]) => init?.method === "POST");
  expect(new Headers(write?.[1]?.headers).get("Idempotency-Key")).toBe(key);
  expect(sessionStorage.getItem(`${lock}:attempt`)).toBeNull();
});

it.each(["create", "cancel"])("shows Retry-After for a rate-limited booking %s without leaving an ambiguity lock", async (operation) => {
  const limited = vi.fn(() => Response.json({ error: { code: "RATE_LIMITED" } }, { status: 429, headers: { "Retry-After": "45" } }));
  const fetch = backend({ "/clubs": () => page(club), "/clubs/club/availability": () => page(slot),
    "/bookings/booking": () => booking, "POST /bookings": limited, "POST /bookings/booking/cancel": limited });
  if (operation === "create") {
    render(<Courts />);
    await userEvent.click(await screen.findByRole("button", { name: /Court 3, Metro Tennis/ }));
    await userEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
    await screen.findByText("Too many attempts. Try again in 45 seconds.");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /Try again in \d+s/ }).disabled).toBe(true);
  } else {
    render(<Bookings initialId={booking.id} />);
    await userEvent.click(await screen.findByRole("button", { name: "Cancel booking" }));
    const dialog = within(screen.getByRole("dialog"));
    await userEvent.click(dialog.getByRole("button", { name: "Cancel booking" }));
    await dialog.findByText("Too many attempts. Try again in 45 seconds.");
    expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Keep booking" }).disabled).toBe(false);
  }
  const write = fetch.mock.calls.find(([, init]) => init?.method === "POST");
  expect(new Headers(write?.[1]?.headers).get("X-CSRF-Token")).toBe("session-csrf");
  expect(limited).toHaveBeenCalledTimes(1);
});

it("announces a fee-only change to the quoted total and waits for an authoritative read before allowing another payment", async () => {
  vi.stubEnv("NEXT_PUBLIC_STRIPE_TEST_PUBLISHABLE_KEY", "pk_test_mock");
  let settle!: (result: { error: { message: string } }) => void;
  const confirmPayment = vi.fn(() => new Promise((resolve) => { settle = resolve; }));
  vi.stubGlobal("Stripe", () => ({ confirmPayment, elements: () => ({ create: () => ({
    on: (event: string, handler: () => void) => { if (event === "ready") handler(); }, mount: vi.fn(), destroy: vi.fn(),
  }) }) }));
  const pending = { ...booking, status: "pending", paymentState: "requires_action", paymentAction: { clientSecret: "intent_secret_test" },
    pricing: { ...booking.pricing, subtotalCents: 2400, feeCents: 350, totalCents: 2750 } };
  const repriced = { ...pending, pricing: { ...pending.pricing, feeCents: 650, totalCents: 3050 } };
  const refreshQuote = vi.fn().mockReturnValueOnce(repriced);
  const read = vi.fn().mockReturnValueOnce(fail("UNKNOWN", 500))
    .mockReturnValueOnce({ ...repriced, retryable: true, failureReason: "payment_declined" });
  backend({ "/clubs": () => page(club), "/clubs/club/availability": () => page(slot), "POST /bookings": () => pending,
    "/bookings/booking": () => refreshQuote.mock.calls.length === 0 ? refreshQuote() : read() });
  render(<Courts />);
  await userEvent.click(await screen.findByRole("button", { name: /Court 3, Metro Tennis/ }));
  await userEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
  await screen.findByRole("button", { name: "Pay $27.50" });
  expect(screen.getByText("The price changed to $27.50. Review and pay.").getAttribute("role")).toBe("status");
  await userEvent.click(screen.getByRole("button", { name: "Check status" }));
  expect((await screen.findByText("The price changed to $30.50. Review and pay.")).getAttribute("role")).toBe("status");
  await userEvent.click(await screen.findByRole("button", { name: "Pay $30.50" }));
  expect(screen.getByText("Processing payment").getAttribute("role")).toBe("status");
  settle({ error: { message: "Raw Stripe details" } });
  await screen.findByText("We couldn’t check your booking status. Try again.");
  expect(screen.queryByText("Raw Stripe details")).toBeNull();
  expect(screen.queryByRole("button", { name: "Pay $30.50" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Check status" }));
  await screen.findByText("Your card was declined. Try another card.");
  expect(screen.getByText("The price changed to $30.50. Review and pay again.")).toBeTruthy();
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Pay $30.50" }).disabled).toBe(false));
  expect(confirmPayment).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(2);
});

it("does not announce a payable price change when the total matches the listed price", async () => {
  const pending = { ...booking, status: "pending", paymentState: "requires_action", paymentAction: { clientSecret: "intent_secret_test" },
    pricing: { ...booking.pricing, subtotalCents: 2200, feeCents: 200, totalCents: 2400 } };
  backend({ "/clubs": () => page(club), "/clubs/club/availability": () => page(slot), "POST /bookings": () => pending });
  render(<Courts />);
  await userEvent.click(await screen.findByRole("button", { name: /Court 3, Metro Tennis/ }));
  await userEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
  await screen.findByRole("heading", { name: "Review and pay" });
  expect(screen.queryByText(/The price changed/)).toBeNull();
});

it("lets the player correct Stripe validation errors without recording a payment attempt", async () => {
  vi.stubEnv("NEXT_PUBLIC_STRIPE_TEST_PUBLISHABLE_KEY", "pk_test_mock");
  const confirmPayment = vi.fn()
    .mockResolvedValueOnce({ error: { type: "validation_error", message: "Raw Stripe details" } })
    .mockResolvedValueOnce({});
  const mount = vi.fn();
  vi.stubGlobal("Stripe", () => ({ confirmPayment, elements: () => ({ create: () => ({
    on: (event: string, handler: () => void) => { if (event === "ready") handler(); }, mount, destroy: vi.fn(),
  }) }) }));
  const pending = { ...booking, status: "pending", paymentState: "requires_action", paymentAction: { clientSecret: "intent_secret_test" } };
  const read = vi.fn(() => booking);
  backend({ "/clubs": () => page(club), "/clubs/club/availability": () => page(slot), "POST /bookings": () => pending,
    "/bookings/booking": read });
  render(<Courts />);
  await userEvent.click(await screen.findByRole("button", { name: /Court 3, Metro Tennis/ }));
  await userEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
  const pay = await screen.findByRole<HTMLButtonElement>("button", { name: "Pay $27.50" });
  await userEvent.click(pay);
  await screen.findByText("Check your payment details and try again.");
  expect(screen.queryByText("Raw Stripe details")).toBeNull();
  expect(read).not.toHaveBeenCalled();
  expect(sessionStorage.getItem("courtside:payment:booking")).toBeNull();
  expect(screen.getByRole("button", { name: "Pay $27.50" })).toBe(pay);
  expect(pay.disabled).toBe(false);
  expect(mount).toHaveBeenCalledTimes(1);
  await userEvent.click(pay);
  await screen.findByRole("heading", { name: "Confirmed" });
  expect(confirmPayment).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalledTimes(1);
});

it("omits unshipped controls on Profile and styles the rating metrics", async () => {
  backend({ "/me": () => account, "/profiles/player/me": () => player, "/profiles/coach/me": () => coach,
    "/me/entitlements": () => ({ playerMembership: { tier: "qualis", billing: { provider: "apple_app_store" } },
      coachMembership: null, grantedEntitlements: ["booking.basic"] }),
  });
  render(<AppShell><Profile /></AppShell>);
  expect((await screen.findByText("3.4")).className).toBe("cs-metric");
  expect(screen.getByText("1500").style.fontFamily).toContain("JetBrains Mono");
  expect(screen.getByText("3.4").hasAttribute("data-metric-pop")).toBe(true);
  expect(screen.getByText("1500").parentElement?.classList.contains("cs-metric-pop")).toBe(true);
  await screen.findByText("No active player trial.");
  expect(screen.getByRole("region", { name: "Membership and billing" }).id).toBe("membership");
  expect(screen.getByText("Billing source: Apple App Store")).toBeTruthy();
  expect(screen.getByText("booking.basic")).toBeTruthy();
  expect(screen.queryByText(/Saved cards|Tennis bag|See plans/i)).toBeNull();
});

it.each([true, false])("focuses the first invalid profile field, or the alert when no details are present (%s)", async (hasDetails) => {
  backend({ "/profiles/player/me": () => player, "PUT /profiles/player/me": () => Response.json({
    error: { code: "VALIDATION_ERROR", details: hasDetails ? { fieldErrors: { selfReportedUtr: ["Out of range"] } } : {} },
  }, { status: 400 }) });
  render(<PlayerCard />);
  await userEvent.click(await screen.findByRole("button", { name: "Edit player card" }));
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  const alert = await screen.findByText("Check your entries and try again.");
  const utr = screen.getByLabelText("UTR (self-reported)");
  expect(document.activeElement).toBe(hasDetails ? utr : alert);
  if (hasDetails) {
    expect(utr.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(utr.getAttribute("aria-describedby")!)?.textContent).toBe("Check this value and try again.");
  } else {
    expect(utr.hasAttribute("aria-invalid")).toBe(false);
  }
});

it("keeps server-owned ratings read-only and confirms discarding dirty edits", async () => {
  backend({ "/profiles/player/me": () => player });
  render(<PlayerCard />);
  expect(await screen.findByText("Provisional")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Edit player card" }));
  expect(screen.queryByLabelText("Courtside rating")).toBeNull();
  fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Changed" } });
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await userEvent.click(within(screen.getByRole("dialog", { name: "Discard changes?" })).getByRole("button", { name: "Discard changes" }));
  expect(screen.getByText("Ace")).toBeTruthy();
  expect(screen.queryByText("Changed")).toBeNull();
});

it("sets up a missing coach profile, submits contract fields, and shows the saved result", async () => {
  const fetch = backend({
    "/profiles/coach/me": () => fail("PROFILE_NOT_FOUND", 404),
    "PUT /profiles/coach/me": () => coach,
  });
  render(<CoachCard isMinor={false} />);
  await userEvent.click(await screen.findByRole("button", { name: "Set up coach profile" }));
  await userEvent.type(screen.getByLabelText("Display name"), "Ace Coach");
  await userEvent.type(screen.getByLabelText("Hourly rate (USD)"), "60");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Coach profile saved.")).toBeTruthy();
  const write = fetch.mock.calls.find(([, init]) => init?.method === "PUT");
  expect(JSON.parse(write?.[1]?.body as string)).toMatchObject({ displayName: "Ace Coach", hourlyRateCents: 6000, isPublic: false });
});

it("stores rackets on the current device and allows removal", async () => {
  render(<TennisBag userId={account.id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Add racket" }));
  await userEvent.type(screen.getByRole("textbox", { name: "Racket" }), "Blade");
  await userEvent.click(screen.getByRole("button", { name: "Save racket" }));
  expect(screen.getByRole("heading", { name: "Blade" })).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Remove racket: Blade" }));
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove racket" }));
  expect(screen.getByText("No rackets yet. Add one to track your strings.")).toBeTruthy();
});

it.each(["add", "edit", "remove"])("preserves another tab's changes on racket %s", async (action) => {
  const key = `courtside:tennis-bag:${account.id}`;
  const existing = { id: "first", name: "Blade", strings: "", tension: "", unit: "lb" };
  const other = { ...existing, id: "second", name: "Pure Aero" };
  localStorage.setItem(key, JSON.stringify([existing]));
  render(<TennisBag userId={account.id} />);
  await screen.findByRole("heading", { name: "Blade" });
  localStorage.setItem(key, JSON.stringify([existing, other]));
  if (action === "remove") {
    await userEvent.click(screen.getByRole("button", { name: "Remove racket: Blade" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove racket" }));
  } else {
    await userEvent.click(screen.getByRole("button", { name: action === "add" ? "Add racket" : "Edit racket: Blade" }));
    const name = screen.getByRole("textbox", { name: "Racket" });
    await userEvent.clear(name);
    await userEvent.type(name, "Pro Staff");
    await userEvent.click(screen.getByRole("button", { name: "Save racket" }));
  }
  const names = JSON.parse(localStorage.getItem(key)!).map((item: { name: string }) => item.name);
  expect(names).toEqual(action === "add" ? ["Blade", "Pure Aero", "Pro Staff"] :
    action === "edit" ? ["Pro Staff", "Pure Aero"] : ["Pure Aero"]);
});

it("shows the dashboard's published availability and does not invent payout status", async () => {
  backend({
    "/me": () => account, "/profiles/coach/me": () => coach, "/classes": () => page(),
    "/coaches/account/availability": () => ({ ...page({ ...slot, durationMinutes: 60, bookable: true }), timezone: "UTC" }),
  });
  render(<AppShell><CoachDashboard /></AppShell>);
  expect(await screen.findByText("60 min · $24.00")).toBeTruthy();
  expect(await screen.findByText("No upcoming public classes.")).toBeTruthy();
  expect(screen.getByText("Not started")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Start sandbox onboarding" }) as HTMLButtonElement).disabled).toBe(true);
});
