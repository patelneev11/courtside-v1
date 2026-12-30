import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Linking } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyClass, parseClass, zonedInstant } from "../screens/class-form";
import { CoachClassesScreen } from "../screens/CoachClassesScreen";
import { EarningsScreen } from "../screens/EarningsScreen";
import { apiError } from "./auth-fixtures";

vi.mock("react-native", async (original) => ({ ...await original<typeof import("react-native")>(), findNodeHandle: () => null }));

type Reply = Response | (() => Response);
let routes: Record<string, Reply[]>;
const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
  const route = `${init?.method ?? "GET"} ${String(input).replace(/^.*\/api\/v1/, "")}`;
  const queue = routes[route];
  const reply = queue?.length === 1 ? queue[0] : queue?.shift();
  if (!reply) throw new Error(`unexpected ${route}`);
  return typeof reply === "function" ? reply() : reply.clone();
});

const session = {
  id: "class-1", coachUserId: "coach-1", name: "Serve clinic", priceCents: 2500, currency: "USD",
  startsAt: "2030-06-01T14:00:00Z", endsAt: "2030-06-01T15:00:00Z", timezone: "America/New_York",
  venue: { name: "City Courts", address: "1 Park Ave", city: "Boston", state: "MA" },
};
const page = (items: unknown[]) => Response.json({ items, nextCursor: null });
const connect = (onboardingState: string, chargesEnabled = false, payoutsEnabled = false) =>
  Response.json({ mode: "sandbox", onboardingState, chargesEnabled, payoutsEnabled });
const link = (minutes: number) => () => Response.json({
  url: "https://connect.stripe.example/setup", expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
});
const keys = (path: string) => fetchMock.mock.calls.filter(([url, init]) => String(url).endsWith(path) && init?.method === "POST")
  .map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"));
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(`${label}, required`), { target: { value } });

function fillClass(price = "25") {
  for (const [label, value] of [["Class name", "Serve clinic"], ["Date", "2030-06-01"], ["Start time", "10:00"], ["End time", "11:00"],
    ["Time zone", "America/New_York"], ["Price", price], ["Capacity", "6"], ["Venue name", "City Courts"],
    ["Street address", "1 Park Ave"], ["City", "Boston"], ["State", "MA"]]) fill(label, value);
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  routes = {
    "GET /coaches/me/classes": [page([])],
    "GET /coaches/me/connect": [connect("not_started")],
    "GET /coaches/me/payouts": [page([])],
  };
});
afterEach(() => {
  cleanup();
  fetchMock.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("class form", () => {
  it("converts venue wall time and rejects times that do not exist", () => {
    expect(zonedInstant("2030-06-01", "10:00", "America/New_York")).toBe("2030-06-01T14:00:00.000Z");
    expect(zonedInstant("2030-03-10", "02:30", "America/New_York")).toBeNull();
    expect(zonedInstant("2030-02-30", "10:00", "UTC")).toBeNull();
  });

  it("validates fields and builds minor units and invite-only by default", () => {
    expect(Object.keys(parseClass(emptyClass).errors)).toEqual(expect.arrayContaining(["name", "date", "venueAddress", "price", "capacity"]));
    const draft = { ...emptyClass, name: "A", date: "2030-06-01", start: "11:00", end: "10:00", timezone: "UTC", price: "12.5",
      capacity: "0", venueName: "V", venueAddress: "1 St", venueCity: "C", venueState: "S" };
    expect(Object.keys(parseClass(draft).errors).sort()).toEqual(["capacity", "end"]);
    expect(parseClass({ ...draft, end: "12:00", capacity: "4" }).input).toMatchObject({ priceCents: 1250, visibility: "invite_only" });
    expect(parseClass({ ...draft, end: "12:00", capacity: "4", currency: "JPY", price: "500" }).input?.priceCents).toBe(500);
  });

  it("accepts a decimal comma but not grouped digits", () => {
    const draft = { ...emptyClass, name: "A", date: "2030-06-01", start: "10:00", end: "11:00", timezone: "UTC",
      capacity: "4", venueName: "V", venueAddress: "1 St", venueCity: "C", venueState: "S" };
    expect(parseClass({ ...draft, price: "12,50" }).input?.priceCents).toBe(1250);
    for (const price of ["1,234.50", "1.234,50", "1,000", "12,"]) {
      expect(parseClass({ ...draft, price }).errors.price).toBeTruthy();
    }
  });
});

describe("Schedule and classes", () => {
  const view = (props: { isMinor?: boolean; onSetUpPayouts?: () => void } = {}) =>
    render(<CoachClassesScreen token="token" isMinor={false} onSetUpPayouts={() => {}} {...props} />);

  it("creates a class once and shows the private code only on that result", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    routes["POST /classes"] = [() => { throw new TypeError("lost"); },
      Response.json({ session, capacity: 6, visibility: "invite_only", joinCode: "SECRET-CODE" }, { status: 201 })];
    view();
    await screen.findByText("No classes yet.");
    click("Create class");
    expect(screen.getByRole("radio", { name: "Invite only" }).getAttribute("aria-checked")).toBe("true");
    fillClass();
    click("Create class");
    await screen.findByText(/it won't be created twice/);
    click("Create class");
    await screen.findByText("SECRET-CODE");
    const [first, second] = keys("/classes");
    expect(second).toBe(first);
    click("Copy code");
    await screen.findByText("Code copied.");
    expect(writeText).toHaveBeenCalledWith("SECRET-CODE");
    click("Done");
    expect(screen.queryByText("SECRET-CODE")).toBeNull();
  });

  it("keeps the draft and links to payout setup for a paid class", async () => {
    routes["POST /classes"] = [apiError("CONNECT_ONBOARDING_REQUIRED", 409)];
    const onSetUpPayouts = vi.fn();
    view({ onSetUpPayouts });
    await screen.findByText("No classes yet.");
    click("Create class");
    fillClass();
    click("Create class");
    await screen.findByText(/Set up payouts before creating a paid class/);
    click("Set up payouts");
    expect(onSetUpPayouts).toHaveBeenCalled();
    expect((screen.getByLabelText("Class name, required") as HTMLInputElement).value).toBe("Serve clinic");
  });

  it("ties validation to fields without sending a request", async () => {
    view();
    await screen.findByText("No classes yet.");
    click("Create class");
    click("Create class");
    expect(screen.getByText("Enter a class name of 1 to 120 characters.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Class name, required"));
    expect(keys("/classes")).toHaveLength(0);
  });

  it("lists classes and a confirmed roster", async () => {
    routes["GET /coaches/me/classes"] = [page([{ session, visibility: "discoverable" }])];
    routes["GET /classes/class-1/roster"] = [page([])];
    view();
    await screen.findByText("Serve clinic");
    expect(screen.getByText("City Courts, 1 Park Ave, Boston, MA")).toBeTruthy();
    expect(screen.getByText("Discoverable")).toBeTruthy();
    click("View roster for Serve clinic");
    await screen.findByText("No confirmed players yet.");
  });

  it("keeps a minor private without loading", () => {
    view({ isMinor: true });
    expect(screen.getByText("Coach classes are available only to eligible adult coaches.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Earnings", () => {
  const view = () => render(<EarningsScreen token="token" isMinor={false} />);

  it("shows readiness separately and opens Stripe only from a press", async () => {
    const openURL = vi.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    routes["GET /coaches/me/connect"] = [connect("complete", true, false)];
    routes["POST /coaches/me/connect/onboarding"] = [link(10)];
    view();
    await screen.findByText("Setup: Complete. Card payments: Enabled. Payouts: Not enabled.");
    await screen.findByText("No payouts yet.");
    await act(async () => { click("Continue setup"); });
    await screen.findByRole("button", { name: "Open Stripe setup" });
    expect(openURL).not.toHaveBeenCalled();
    click("Open Stripe setup");
    expect(openURL).toHaveBeenCalledWith("https://connect.stripe.example/setup");
  });

  it("replaces an expired link with a new request and key", async () => {
    routes["POST /coaches/me/connect/onboarding"] = [link(-1), link(10)];
    view();
    fireEvent.click(await screen.findByRole("button", { name: "Set up payouts" }));
    await screen.findByRole("button", { name: "Open Stripe setup" });
    const [first, second] = keys("/onboarding");
    expect(second).not.toBe(first);
  });

  it("retries when Stripe is unavailable", async () => {
    routes["GET /coaches/me/connect"] = [apiError("BOOKING_PROVIDER_UNAVAILABLE", 503), connect("pending")];
    view();
    await screen.findByText(/Stripe setup is unavailable\./);
    click("Retry payout setup");
    await screen.findByRole("button", { name: "Continue setup" });
  });

  it("lists every payout status without inventing an arrival date or actions", async () => {
    routes["GET /coaches/me/payouts"] = [page(["pending", "in_transit", "paid", "failed", "canceled"].map((status, index) => ({
      id: String(index), status, currency: "USD", amountCents: 1000 + index, createdAt: "2030-06-01T12:00:00Z",
      estimatedArrivalAt: status === "in_transit" ? "2030-06-03T12:00:00Z" : null,
    })))];
    view();
    await screen.findByText("Status: Failed");
    for (const name of ["Pending", "In transit", "Paid", "Canceled"]) expect(screen.getByText(`Status: ${name}`)).toBeTruthy();
    expect(screen.getByText("$10.00")).toBeTruthy();
    const created = new Date("2030-06-01T12:00:00Z").toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    expect(screen.getAllByText(`Created ${created}`)).toHaveLength(5);
    expect(screen.getAllByText("No arrival estimate")).toHaveLength(4);
    expect(screen.getByText("Estimated arrival Jun 3, 2030")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: /retry/i })).toBeNull());
  });
});
