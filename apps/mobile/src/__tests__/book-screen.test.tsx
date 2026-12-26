import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Linking } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Booking, ClassSession, Club, CourtSlot, LessonSlot, PublicCoach } from "../api/bookings";
import { BookScreen } from "../screens/BookScreen";
import { dateWindow, money } from "../screens/court-format";
import { stripeFailure } from "../screens/stripe-result";
import { apiError } from "./auth-fixtures";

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
  fireEvent.click(await screen.findByRole("button", { name: /Court 1, Riverside/ }));
  expect(screen.getByRole("heading", { name: "Court details" })).toBeTruthy();
  expect(screen.getByText(/60 minutes/)).toBeTruthy();
  click("Continue to payment");
  expect(screen.getByRole("heading", { name: "Review and pay" })).toBeTruthy();
}

beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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
    fireEvent.click(await screen.findByRole("button", { name: `View details, booking ${pending.id}` }));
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
    expect(await screen.findByRole("button", { name: /Court 1, Riverside.*20/ })).toBeTruthy();
    click("Book on Hilltop site");
    expect(openURL).toHaveBeenCalledWith(external.externalBookingUrl);
    expect(screen.getByText("Courtside doesn't take payment or confirm this booking.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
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
    click(/See plans, locked, Grand Slam priority/);
    expect(onSeePlans).toHaveBeenCalledOnce();
  });

  it("reuses the reservation idempotency key, shows the server total, then checks the result after Stripe", async () => {
    await enterCheckout();
    fetchMock.mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(Response.json({ ...pending, pricing: { ...pending.pricing, subtotalCents: 2100, totalCents: 2300 } }, { status: 201 }))
      .mockResolvedValueOnce(Response.json(booking));
    click("Reserve and check price");
    expect(await screen.findByText("We're checking your booking. Don't pay or book again.")).toBeTruthy();
    click("Check status");
    expect(await screen.findByText(/The price changed to \$23.00/)).toBeTruthy();
    expect(screen.getByText("Booking fee: $2.00")).toBeTruthy();
    expect(screen.getByText("Cancellation is subject to the club’s policy.")).toBeTruthy();
    const first = new Headers(fetchMock.mock.calls[2][1]?.headers).get("Idempotency-Key");
    expect(first).toBeTruthy();
    expect(new Headers(fetchMock.mock.calls[3][1]?.headers).get("Idempotency-Key")).toBe(first);
    click("Pay $23.00");
    expect(await screen.findByText("You're booked.")).toBeTruthy();
    expect(screen.getByText("Booking reference: booking-1")).toBeTruthy();
  });

  it("preserves the original request and key after Change and reselecting the same court", async () => {
    await enterCheckout();
    fetchMock.mockRejectedValueOnce(new Error("response lost"));
    click("Reserve and check price");
    await screen.findByText("We're checking your booking. Don't pay or book again.");
    fetchMock.mockResolvedValueOnce(page([slot]));
    click("Change");
    fireEvent.click(await screen.findByRole("button", { name: /Court 1, Riverside/ }));
    click("Continue to payment");
    fetchMock.mockResolvedValueOnce(Response.json(booking));
    click("Check status");
    expect(await screen.findByText("You're booked.")).toBeTruthy();
    const writes = fetchMock.mock.calls.map(([, init]) => init).filter((init) => init?.method === "POST");
    expect(writes).toHaveLength(2);
    expect(writes[0]?.body).toBe(writes[1]?.body);
    expect(new Headers(writes[0]?.headers).get("Idempotency-Key")).toBe(new Headers(writes[1]?.headers).get("Idempotency-Key"));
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

  it("lists My bookings, keeps a booking, retries cancellation, and moves the refunded booking to Past", async () => {
    fetchMock.mockResolvedValueOnce(page([booking])).mockResolvedValueOnce(Response.json(booking))
      .mockResolvedValueOnce(apiError("CANCELLATION_NOT_ALLOWED", 409))
      .mockResolvedValueOnce(Response.json({ ...booking, status: "cancelled", paymentState: "refunded" }));
    render(<BookScreen token="test-session" canBookCourts onSeePlans={vi.fn()} />);
    click("My bookings");
    const details = await screen.findByRole("button", { name: "View details, booking booking-1" });
    expect(details.textContent).toBe("View details");
    fireEvent.click(details);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel booking" }));
    click("Keep booking");
    expect(screen.queryByText("Cancel this booking?")).toBeNull();
    click("Cancel booking");
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel booking" }));
    expect(await screen.findByText("We couldn't cancel. Your booking is unchanged.")).toBeTruthy();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel booking" }));
    expect(await screen.findByText("Booking cancelled. Payment refunded.")).toBeTruthy();
    click("Back to my bookings");
    expect(screen.getByText("No upcoming bookings.")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Past" }));
    expect(screen.getByText("Refunded")).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
  });
});

const coach: PublicCoach = {
  userId: "adult-coach", displayName: "Taylor", bio: "Tennis coach", certifications: ["PTR"],
  playingBackground: "College tennis", hourlyRateCents: 5000, homeCity: "Cambridge", homeState: "MA",
};
const lesson: LessonSlot = { slotRef: "lesson-slot", startsAt: slot.startsAt, endsAt: slot.endsAt,
  durationMinutes: 60, priceCents: 5000, currency: "USD", bookable: true };
const session: ClassSession = {
  id: "class-1", coachUserId: coach.userId, name: "Clay clinic", startsAt: slot.startsAt, endsAt: slot.endsAt,
  timezone: slot.timezone, currency: "USD", priceCents: 0,
};
const classBooking: Booking = { ...booking, item: { kind: "class", classId: session.id }, paymentState: "not_required" };

describe("Coach and class booking", () => {
  function openBook(tab: string) {
    render(<BookScreen token="test-session" canBookCourts onSeePlans={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: tab }));
  }

  it.each([
    ["AGE_INELIGIBLE", "We couldn't verify that your account meets the age requirements for this booking.", "Back to coaches"],
    ["MINOR_BOOKING_RESTRICTED", "One-to-one lessons are only available to adults.", "Browse classes"],
    ["success", "Review and pay", ""],
  ])("handles lesson booking: %s", async (code, expected, recovery) => {
    fetchMock.mockImplementation(async (input, init) => {
      const { pathname } = new URL(String(input));
      if (pathname.endsWith("/coaches")) return page([coach]);
      if (pathname.endsWith("/availability")) return Response.json({ items: [lesson], nextCursor: null, timezone: "UTC" });
      if (pathname.endsWith("/coaches/adult-coach")) return Response.json(coach);
      if (pathname.endsWith("/bookings") && init?.method === "POST") return code === "success"
        ? Response.json({ ...pending, item: { kind: "lesson", coachUserId: coach.userId, startsAt: lesson.startsAt, endsAt: lesson.endsAt } })
        : apiError(code, 403);
      return page([]);
    });
    openBook("Coaches");
    const card = await screen.findByRole("button", { name: /Taylor, Cambridge, MA.*PTR/ });
    expect(screen.queryByText("Unpublished minor coach")).toBeNull();
    fireEvent.click(card);
    fireEvent.click(await screen.findByRole("button", { name: /60 minutes/ }));
    click("Book lesson");
    expect(await screen.findByText(expected)).toBeTruthy();
    const write = fetchMock.mock.calls.find(([, init]) => init?.method === "POST")?.[1];
    expect(JSON.parse(String(write?.body))).toEqual({ kind: "lesson", coachUserId: coach.userId, slotRef: lesson.slotRef,
      startsAt: lesson.startsAt, endsAt: lesson.endsAt });
    if (recovery) {
      expect(screen.getAllByRole("button", { name: recovery }).length).toBeGreaterThan(0);
      expect(screen.queryByRole("button", { name: /^Pay / })).toBeNull();
    } else expect(button(/^Pay /)).toBeTruthy();
  });

  it.each(["list", "code"])("books a class from %s with one idempotent write", async (source) => {
    fetchMock.mockImplementation(async (input, init) => {
      if (init?.method === "POST") return Response.json(classBooking);
      return String(input).endsWith("/classes") ? page([session]) : page([]);
    });
    openBook("Classes");
    await screen.findByRole("heading", { name: "Your classes" });
    if (source === "list") {
      fireEvent.click(await screen.findByRole("button", { name: "View class, Clay clinic" }));
      click("Join class");
    } else {
      fireEvent.change(screen.getByLabelText("Class code"), { target: { value: "  AbC  " } });
      click("Join with code");
    }
    expect(await screen.findByText("You're booked.")).toBeTruthy();
    const writes = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes).toHaveLength(1);
    expect(String(writes[0][0])).toMatch(source === "list" ? /\/bookings$/ : /\/classes\/join-by-code$/);
    expect(JSON.parse(String(writes[0][1]?.body))).toEqual(source === "list" ? { kind: "class", classId: session.id } : { code: "AbC" });
    expect(new Headers(writes[0][1]?.headers).get("Idempotency-Key")).toBeTruthy();
  });
});
