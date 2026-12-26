import { afterEach, describe, expect, it, vi } from "vitest";
import { createPilotApiClubFixture, createPilotDeepLinkClubFixture } from "../src/index.js";

const window = { startAt: "2030-07-12T00:00:00Z", endAt: "2030-07-13T00:00:00Z" };

describe("pilot city club fixtures", () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ["courtreserve", "America/New_York", 3_500, true, true, true],
    ["playbypoint", "America/Los_Angeles", 4_250, false, true, true],
    ["club_automation", "America/Chicago", 2_995, true, false, false],
    ["rec", "America/Chicago", 1_500, false, true, false],
  ] as const)("normalizes %s inventory and declared capabilities", async (provider, clubTimeZone, amountMinor, holds, cancellations, webhooks) => {
    const club = createPilotApiClubFixture(provider);
    expect(club.provider).toBe(provider);
    expect(club.capabilities).toEqual({ bookable: true, holds, cancellations, webhooks });
    const availability = await club.getAvailability(window);
    expect(availability).toMatchObject({ status: "available", slots: [{ clubTimeZone, quote: { currency: "USD", amountMinor } }] });
    await expect(club.getAvailability({ ...window, endAt: "2030-07-12T01:00:00Z" }))
      .resolves.toEqual({ status: "available", slots: [] });
    if (availability.status !== "available" || !availability.slots[0]) throw new Error("Expected fixture inventory");
    const { slotRef } = availability.slots[0];
    const hold = await club.hold(slotRef, "hold");
    expect(hold.status).toBe(holds ? "held" : "unsupported");
    const book = await club.book(hold.status === "held" ? hold.holdRef : slotRef, "book");
    if (book.status !== "booked") throw new Error("Expected a confirmed booking");
    await expect(club.cancel(book.bookingRef, "cancel")).resolves.toMatchObject({
      status: cancellations ? "cancelled" : "unsupported",
    });
  });

  it.each(["new-york", "los-angeles"] as const)("links out in %s without payment or confirmation", async (city) => {
    const club = createPilotDeepLinkClubFixture(city);
    expect(club).toMatchObject({ provider: "deep_link", capabilities: { bookable: false } });
    await expect(club.getAvailability(window)).resolves.toEqual({
      status: "deep_link", deepLinkUrl: `https://${city}.example.test/book`, collectsPayment: false, providesConfirmation: false,
    });
    await expect(club.book("slot", "book")).resolves.toEqual({ status: "unsupported" });
    await expect(club.reconcileOperation({ requestId: "book" })).resolves.toEqual({ status: "unsupported" });
  });

  it("reconciles a lost booking and cancellation by request ID and provider reference", async () => {
    const club = createPilotApiClubFixture("playbypoint", { ambiguousRequestIds: ["book", "cancel"] });
    const available = await club.getAvailability(window);
    if (available.status !== "available" || !available.slots[0]) throw new Error("Expected fixture inventory");
    await expect(club.reconcileOperation({ requestId: "book" })).resolves.toEqual({ status: "not_found" });
    const ambiguous = { status: "ambiguous", reconciliationRequired: true };
    await expect(club.book(available.slots[0].slotRef, "book")).resolves.toEqual(ambiguous);
    const book = await club.reconcileOperation({ requestId: "book" });
    if (book.status !== "booked") throw new Error("Expected a reconciled booking");
    await expect(club.reconcileOperation({ bookingRef: book.bookingRef })).resolves.toEqual(book);
    await expect(club.getAvailability(window)).resolves.toEqual({ status: "available", slots: [] });
    await expect(club.cancel(book.bookingRef, "cancel")).resolves.toEqual(ambiguous);
    const canceled = { status: "cancelled", bookingRef: book.bookingRef };
    await expect(club.reconcileOperation({ requestId: "cancel" })).resolves.toEqual(canceled);
    await expect(club.reconcileOperation({ bookingRef: book.bookingRef })).resolves.toEqual(canceled);
    await expect(club.getAvailability(window)).resolves.toEqual(available);
  });

  it.each([
    ["outage", "club_unavailable", 300, true],
    ["timeout", "timeout", 5_000, false],
  ] as const)("reports provider %s without pretending inventory is available", async (availabilityFault, code, delay, retryable) => {
    vi.useFakeTimers();
    const club = createPilotApiClubFixture("courtreserve", { availabilityFault });
    const availability = club.getAvailability(window);
    const expected = expect(availability).rejects.toMatchObject({ code, retryable, provider: "courtreserve" });
    const settled = vi.fn();
    void availability.catch(settled);
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expected;
  });
});
