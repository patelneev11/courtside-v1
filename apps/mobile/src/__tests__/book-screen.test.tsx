import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AccessibilityInfo, Linking, Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Booking, Club, CourtSlot } from "../api/bookings";
import { BookScreen } from "../screens/BookScreen";
import { courtTime, dateWindow, money } from "../screens/court-format";
import { stripeFailure } from "../screens/stripe-result";
import { apiError } from "./auth-fixtures";

vi.mock("react-native", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-native")>(),
  findNodeHandle: () => null,
}));

vi.mock("../screens/SandboxPayment", () => ({
  SandboxPayment: ({ total, onComplete }: { total: string; onComplete: () => Promise<void> }) =>
    <button onClick={() => { void onComplete(); }}>Pay {total}</button>,
}));

const fetchMock = vi.fn<typeof fetch>();
const club: Club = {
  id: "club-1", name: "Riverside", city: "Cambridge", state: "MA", timezone: "America/New_York",
  bookingMode: "integrated", externalBookingUrl: null,
  capabilities: { supportsHold: true, supportsCancel: true, supportsWebhooks: true },
};
const external: Club = { ...club, id: "club-2", name: "Hilltop", bookingMode: "external_link", externalBookingUrl: "https://hilltop.example/book" };
const slot: CourtSlot = {
  slotRef: "slot-1", courtName: "Court 1", startsAt: "2099-01-03T16:00:00Z", endsAt: "2099-01-03T17:00:00Z",
  timezone: club.timezone, priceCents: 2000, currency: "USD",
};
const booking: Booking = {
  id: "booking-1", item: { kind: "court", clubId: club.id, slotRef: slot.slotRef },
  startsAt: slot.startsAt, endsAt: slot.endsAt, timezone: slot.timezone, status: "confirmed",
  pricing: { currency: "USD", subtotalCents: 2000, feeCents: 200, totalCents: 2200 },
  paymentState: "succeeded", failureReason: null, retryable: false, paymentAction: null,
  createdAt: slot.startsAt, updatedAt: slot.startsAt,
};
const pending: Booking = { ...booking, status: "pending", paymentState: "requires_action", paymentAction: { clientSecret: "test-intent-secret" } };
const page = <T,>(items: T[]) => Response.json({ items, nextCursor: null });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));

function search() {
  fireEvent.change(screen.getByLabelText("Location"), { target: { value: "Cambridge, MA" } });
  click("Find courts");
}

async function enterCheckout(onSeePlans = vi.fn()) {
  fetchMock.mockResolvedValueOnce(page([club])).mockResolvedValueOnce(page([slot]));
  render(<BookScreen token="test-session" canBookCourts onSeePlans={onSeePlans} />);
  search();
  fireEvent.click(await screen.findByRole("button", { name: `${courtTime(slot.startsAt, slot.timezone)} · $20.00, Court 1, Riverside` }));
  expect(screen.getByRole("heading", { name: "Court details" })).toBeTruthy();
  expect(screen.getByText(/60 minutes/)).toBeTruthy();
  click("Continue to payment");
  expect(screen.getByRole("heading", { name: "Review and pay" })).toBeTruthy();
}

beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Platform.OS = "web";
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("Book", () => {
  it("formats booking prices in each currency's minor units", () => {
    const asCurrency = (amount: number, currency: string) => new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount);
    expect(money(1234, "JPY")).toBe(asCurrency(1234, "JPY"));
    expect(money(0, "JPY")).toBe(asCurrency(0, "JPY"));
    expect(money(1234, "USD")).toBe(asCurrency(12.34, "USD"));
    expect(money(1234, "KWD")).toBe(asCurrency(1.234, "KWD"));
  });

  it("lets coaches view court details but does not offer checkout", async () => {
    fetchMock.mockResolvedValueOnce(page([club])).mockResolvedValueOnce(page([slot]));
    render(<BookScreen token="test-session" canBookCourts={false} onSeePlans={vi.fn()} />);
    search();
    fireEvent.click(await screen.findByRole("button", { name: /Court 1, Riverside/ }));
    expect(screen.getByText("Court booking requires a player account.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Continue to payment" })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("blocks resuming a pending court payment without a player role", async () => {
    fetchMock.mockResolvedValueOnce(page([pending])).mockResolvedValueOnce(Response.json(pending));
    render(<BookScreen token="test-session" canBookCourts={false} onSeePlans={vi.fn()} />);
    click("My bookings");
    fireEvent.click(await screen.findByRole("button", { name: `View details for booking ${pending.id}` }));
    fireEvent.click(await screen.findByRole("button", { name: "Resume payment" }));
    expect(screen.getByText("Court booking requires a player account.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Pay / })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("gives safe payment guidance for declined cards, authentication failures, and unmapped errors", () => {
    expect(stripeFailure("card_declined")).toBe("Your card was declined. Try another card.");
    expect(stripeFailure("expired_card")).toBe("Your card expired. Try another card.");
    expect(stripeFailure("payment_intent_authentication_failure")).toBe("We couldn't verify your card. Try again.");
    expect(stripeFailure()).toBe("We couldn't complete your payment. Check your booking status before retrying.");
    expect(stripeFailure("api_error")).toBe(stripeFailure());
  });

  it("uses the club timezone across a daylight-saving transition", () => {
    expect(dateWindow("2027-03-14", "America/New_York")).toEqual({
      startsAt: "2027-03-14T05:00:00.000Z", endsAt: "2027-03-15T04:00:00.000Z",
    });
    expect(dateWindow("2027-02-29", "UTC")).toBeNull();
  });

  it("shows missing location, loading, results, and opens a link-only club without requesting its availability", async () => {
    const openURL = vi.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    const clubs = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(clubs.promise).mockResolvedValueOnce(page([slot]));
    render(<BookScreen token="test-session" canBookCourts onSeePlans={vi.fn()} />);
    expect(screen.getByText("Enter a city or ZIP to find courts.")).toBeTruthy();
    search();
    expect(screen.getByText("Loading courts…")).toBeTruthy();
    clubs.resolve(page([club, external]));
    expect(await screen.findByText("2 clubs found")).toBeTruthy();
    expect(await screen.findByRole("button", { name: /\$20\.00, Court 1, Riverside/ })).toBeTruthy();
    click("Book on Hilltop site");
    expect(openURL).toHaveBeenCalledWith(external.externalBookingUrl);
    expect(screen.getByText("Courtside doesn't take payment or confirm this booking.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("uses the singular result count for one club", async () => {
    fetchMock.mockResolvedValueOnce(page([club])).mockResolvedValueOnce(page([]));
    render(<BookScreen token="test-session" canBookCourts onSeePlans={vi.fn()} />);
    search();
    expect(await screen.findByText("1 club found")).toBeTruthy();
  });

  it("retries club discovery and returns an empty state", async () => {
    fetchMock.mockResolvedValueOnce(apiError("UNAVAILABLE", 503)).mockResolvedValueOnce(page([]));
    render(<BookScreen token="test-session" canBookCourts onSeePlans={vi.fn()} />);
    search();
    expect(await screen.findByText("We couldn't load courts. Try again.")).toBeTruthy();
    click("Retry courts");
    expect(await screen.findByText("No courts match. Try another date or a wider radius.")).toBeTruthy();
    expect(button("Clear filters")).toBeTruthy();
  });

  it("keeps discovery usable when one club's live availability fails", async () => {
    fetchMock.mockResolvedValueOnce(page([club, external])).mockResolvedValueOnce(apiError("BOOKING_PROVIDER_UNAVAILABLE", 503))
      .mockResolvedValueOnce(page([slot]));
    render(<BookScreen token="test-session" canBookCourts onSeePlans={vi.fn()} />);
    search();
    expect(await screen.findByText("Live times unavailable for Riverside.")).toBeTruthy();
    expect(button("Book on Hilltop site")).toBeTruthy();
    click("Retry Riverside");
    expect(await screen.findByRole("button", { name: /Court 1, Riverside/ })).toBeTruthy();
  });

  it("blocks payment when the server reports Grand Slam priority", async () => {
    const onSeePlans = vi.fn();
    await enterCheckout(onSeePlans);
    fetchMock.mockResolvedValueOnce(apiError("ENTITLEMENT_REQUIRED", 403));
    click("Reserve and check price");
    expect(await screen.findByText("Grand Slam members can book this now.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Pay / })).toBeNull();
    click(/View membership, locked, Grand Slam priority/);
    expect(onSeePlans).toHaveBeenCalledOnce();
  });

  it("reuses the reservation idempotency key, shows the server total, then checks the result after Stripe", async () => {
    await enterCheckout();
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    click("Reserve and check price");
    expect(await screen.findByText("We couldn't confirm if your booking went through. Don't pay again — check My bookings or try again.")).toBeTruthy();
    const first = new Headers(fetchMock.mock.calls[2][1]?.headers).get("Idempotency-Key");
    expect(first).toBeTruthy();
    fetchMock.mockResolvedValueOnce(page([slot]))
      .mockResolvedValueOnce(Response.json({ ...pending, pricing: { ...pending.pricing, subtotalCents: 2100, totalCents: 2300 } }, { status: 201 }))
      .mockResolvedValueOnce(Response.json(booking));
    click("Change");
    fireEvent.click(await screen.findByRole("button", { name: /Court 1, Riverside/ }, { timeout: 3000 }));
    click("Continue to payment");
    click("Check status");
    expect(await screen.findByText(/The price changed to \$23.00/)).toBeTruthy();
    expect(screen.getByText("Booking fee: $2.00")).toBeTruthy();
    expect(screen.queryByText("Cancellation is subject to the club’s policy.")).toBeNull();
    expect(fetchMock.mock.calls[4][1]?.body).toBe(fetchMock.mock.calls[2][1]?.body);
    expect(new Headers(fetchMock.mock.calls[4][1]?.headers).get("Idempotency-Key")).toBe(first);
    click("Pay $23.00");
    expect(await screen.findByText("You're booked.")).toBeTruthy();
    expect(screen.getByText("Booking reference: booking-1")).toBeTruthy();
  });

  it("shows pending, can check status, and reports terminal failure and refunds", async () => {
    await enterCheckout();
    fetchMock.mockResolvedValueOnce(Response.json({ ...pending, paymentAction: null, paymentState: "processing" }))
      .mockResolvedValueOnce(Response.json({ ...booking, status: "failed", paymentState: "refunded", failureReason: "provider_rejected" }));
    click("Reserve and check price");
    expect(await screen.findByRole("heading", { name: "Confirming your booking" })).toBeTruthy();
    click("Check status");
    expect(await screen.findByText(/We couldn't confirm this booking.*Payment refunded/)).toBeTruthy();
    expect(button("Choose another time")).toBeTruthy();
  });

  it("keeps the same reservation identity when returning to a payable pending booking", async () => {
    await enterCheckout();
    fetchMock.mockResolvedValueOnce(Response.json(pending)).mockResolvedValueOnce(page([pending]));
    click("Reserve and check price");
    await screen.findByRole("button", { name: /^Pay / });
    click("Check booking status");
    click("View my bookings");
    await screen.findByRole("button", { name: /View details for booking/ });
    click("Back to Book");
    fireEvent.click(await screen.findByRole("button", { name: /Court 1, Riverside/ }));
    click("Continue to payment");
    fetchMock.mockResolvedValueOnce(Response.json(pending));
    click("Reserve and check price");
    await screen.findByRole("button", { name: /^Pay / });
    const writes = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes).toHaveLength(1);
    expect(new Headers(writes[0][1]?.headers).get("Idempotency-Key")).toBeTruthy();
    expect(fetchMock.mock.lastCall?.[0]).toMatch(/\/bookings\/booking-1$/);
  });

  it("recovers an idempotency conflict with the original request and key", async () => {
    await enterCheckout();
    fetchMock.mockResolvedValueOnce(apiError("IDEMPOTENCY_CONFLICT", 409)).mockResolvedValueOnce(Response.json(booking));
    await act(async () => { click("Reserve and check price"); });
    fireEvent.click(await screen.findByRole("button", { name: "Check status" }));
    expect(await screen.findByText("You're booked.")).toBeTruthy();
    const writes = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes).toHaveLength(2);
    expect(writes[1][1]?.body).toBe(writes[0][1]?.body);
    expect(new Headers(writes[1][1]?.headers).get("Idempotency-Key"))
      .toBe(new Headers(writes[0][1]?.headers).get("Idempotency-Key"));
  });

  it("lists My bookings, keeps a booking, retries cancellation, and moves the refunded booking to Past", async () => {
    fetchMock.mockResolvedValueOnce(page([booking])).mockResolvedValueOnce(Response.json(booking))
      .mockResolvedValueOnce(apiError("CANCELLATION_NOT_ALLOWED", 409))
      .mockResolvedValueOnce(Response.json({ ...booking, status: "cancelled", paymentState: "refunded" }));
    render(<BookScreen token="test-session" canBookCourts onSeePlans={vi.fn()} />);
    click("My bookings");
    fireEvent.click(await screen.findByRole("button", { name: "View details for booking booking-1" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel booking" }));
    click("Keep booking");
    expect(screen.queryByText("Cancel this booking?")).toBeNull();
    click("Cancel booking");
    const dialog = within(await screen.findByRole("dialog"));
    await act(async () => { fireEvent.click(dialog.getByRole("button", { name: "Cancel booking" })); });
    expect(screen.getByText("This booking cannot be cancelled.")).toBeTruthy();
    await act(async () => { fireEvent.click(dialog.getByRole("button", { name: "Cancel booking" })); });
    expect(screen.getByText("Booking cancelled. Payment refunded.")).toBeTruthy();
    click("Back to my bookings");
    expect(screen.getByText("No upcoming bookings.")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Past" }));
    expect(screen.getByRole("radio", { name: "Past" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Refunded")).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
  });

  it("keeps a confirmed booking after an unknown cancellation failure, announces the status, and checks again", async () => {
    Platform.OS = "ios";
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(page([booking])).mockResolvedValueOnce(Response.json(booking))
      .mockResolvedValueOnce(apiError("REQUEST_FAILED", 502)).mockResolvedValueOnce(Response.json(booking));
    render(<BookScreen token="test-session" canBookCourts onSeePlans={vi.fn()} />);
    click("My bookings");
    fireEvent.click(await screen.findByRole("button", { name: "View details for booking booking-1" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel booking" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel booking" }));
    expect(await screen.findByText("Cancellation is being confirmed.")).toBeTruthy();
    expect(screen.getByText("Confirmed")).toBeTruthy();
    await waitFor(() => expect(announce).toHaveBeenCalledWith("Cancellation is being confirmed."));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Cancel booking" })).toBeNull());
    click("Check status");
    await waitFor(() => expect(screen.queryByText("Cancellation is being confirmed.")).toBeNull());
    expect(button("Cancel booking")).toBeTruthy();
  });

  it("opens a public coach profile, chooses a lesson time and submits the lesson to shared checkout", async () => {
    const coach = { userId: "coach-1", displayName: "Court Coach", certifications: ["PTR"], bio: "Local coach",
      hourlyRateCents: 3500, playingBackground: null, homeCity: "Cambridge", homeState: "MA" };
    const { startsAt, endsAt, slotRef } = slot;
    const item = { kind: "lesson", coachUserId: coach.userId, startsAt, endsAt, slotRef };
    fetchMock.mockResolvedValueOnce(page([coach])).mockResolvedValueOnce(Response.json(coach))
      .mockResolvedValueOnce(Response.json({ items: [{ ...slot, durationMinutes: 60, bookable: true }], timezone: "UTC", nextCursor: null }))
      .mockResolvedValueOnce(apiError("AGE_INELIGIBLE", 403))
      .mockResolvedValueOnce(apiError("MINOR_BOOKING_RESTRICTED", 403))
      .mockResolvedValueOnce(Response.json({ ...booking, item }));
    render(<BookScreen token="test-session" canBookCourts onSeePlans={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Coaches" }));
    const card = await screen.findByRole("link", { name: /^Court Coach.*Cambridge, MA.*From \$35\.00\/hr.*PTR$/ });
    expect(screen.getByText("1 coach found")).toBeTruthy();
    expect(within(card).getByText("Court Coach")).toBeTruthy();
    expect(within(card).getByText("PTR")).toBeTruthy();
    fireEvent.click(card);
    fireEvent.click(await screen.findByRole("button", { name: /^4:00 PM · \$20.00, Court Coach,/ }));
    expect(screen.getByText("Local coach")).toBeTruthy();
    click("Book lesson");
    await act(async () => { click("Reserve and check price"); });
    expect(await screen.findByText(/couldn't verify your age eligibility/)).toBeTruthy();
    await act(async () => { click("Reserve and check price"); });
    expect(await screen.findByText(/under 18 can't book one-on-one lessons/)).toBeTruthy();
    click("Reserve and check price");
    expect(await screen.findByText("You're booked.")).toBeTruthy();
    expect(fetchMock.mock.calls[2][0]).toMatch(/coaches\/coach-1\/availability\?startsAt=/);
    expect(JSON.parse(fetchMock.mock.calls[3][1]?.body as string)).toEqual(item);
  });

  it("hides one-on-one lesson times for minors and handles empty and failed coach discovery", async () => {
    fetchMock.mockResolvedValueOnce(apiError("UNAVAILABLE", 503)).mockResolvedValueOnce(page([]));
    render(<BookScreen token="test-session" canBookCourts isMinor onSeePlans={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Coaches" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry coaches" }));
    expect(await screen.findByText(/No coaches found/)).toBeTruthy();
    const coach = { userId: "coach-1", displayName: "Court Coach", certifications: [], hourlyRateCents: null };
    fetchMock.mockResolvedValueOnce(page([coach])).mockResolvedValueOnce(Response.json(coach));
    click("Find coaches");
    fireEvent.click(await screen.findByRole("link", { name: "Court Coach" }));
    expect(await screen.findByText(/under 18 can't book one-on-one lessons/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Book lesson" })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("joins a listed class through shared checkout and handles invalid and valid invitation codes", async () => {
    const session = { ...slot, id: "class-1", coachUserId: "coach-1", name: "Doubles clinic" };
    const item = { kind: "class", classId: session.id };
    const classBooking = { ...booking, item };
    fetchMock.mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/classes")) return page([session]);
      if (path.endsWith("/bookings") && init?.method !== "POST") return page([]);
      if (path.endsWith("/bookings")) return Response.json(classBooking);
      const prior = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/classes/join-by-code")).length;
      return prior === 1 ? apiError("CLASS_CODE_NOT_FOUND", 404) : Response.json(classBooking);
    });
    render(<BookScreen token="test-session" canBookCourts onSeePlans={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Classes" }));
    fireEvent.click(await screen.findByRole("button", { name: "View class details for Doubles clinic" }));
    click("Join class");
    click("Reserve and check price");
    expect(await screen.findByText("You're booked.")).toBeTruthy();
    const listedWrite = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith("/bookings") && init?.method === "POST");
    expect(JSON.parse(listedWrite?.[1]?.body as string)).toEqual(item);
    click("Done");
    click("Back to classes");
    expect(await screen.findByText(/You haven't joined a class/)).toBeTruthy();
    expect((button("Find class") as HTMLButtonElement).disabled).toBe(true);
    const code = screen.getByLabelText("Class code");
    expect(code.getAttribute("autocapitalize")).toBe("none");
    fireEvent.change(code, { target: { value: "  TestCode  " } });
    click("Find class");
    await act(async () => { click("Join class"); });
    expect(await screen.findByText(/That code didn't match a class/)).toBeTruthy();
    click("Join class");
    expect(await screen.findByText("You're booked.")).toBeTruthy();
    const [first, second] = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/classes/join-by-code"));
    expect(JSON.parse(first[1]?.body as string)).toEqual({ code: "TestCode" });
    expect(new Headers(first[1]?.headers).get("Idempotency-Key")).toBe(new Headers(second[1]?.headers).get("Idempotency-Key"));
  });

  it("blocks a different slot while an ambiguous attempt is being reconciled", async () => {
    await enterCheckout();
    fetchMock.mockRejectedValueOnce(new Error("response lost"));
    await act(async () => { click("Reserve and check price"); });
    await screen.findByText(/couldn't confirm if your booking went through/);
    fetchMock.mockResolvedValueOnce(page([{ ...slot, slotRef: "slot-2", courtName: "Court 2" }]));
    click("Change");
    fireEvent.click(await screen.findByRole("button", { name: /Court 2, Riverside/ }));
    click("Continue to payment");
    expect(button("Reserve and check price").getAttribute("aria-disabled")).toBe("true");
    click("Reserve and check price");
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    fetchMock.mockResolvedValueOnce(Response.json(booking));
    click("Check status");
    expect(await screen.findByText("You're booked.")).toBeTruthy();
    const writes = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes).toHaveLength(2);
    expect(writes[1][1]?.body).toBe(writes[0][1]?.body);
    expect(new Headers(writes[1][1]?.headers).get("Idempotency-Key")).toBe(new Headers(writes[0][1]?.headers).get("Idempotency-Key"));
  });
});
