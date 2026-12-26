import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeepLinkClubAdapter, createFakeClubAdapter } from "../src/index.js";

afterEach(() => vi.useRealTimers());

const window = { startAt: "2026-07-01T16:00:00Z", endAt: "2026-07-01T18:00:00Z" };
const slot = {
  slotRef: "court_fixture",
  startAt: "2026-07-01T12:00:00-04:00",
  endAt: "2026-07-01T13:00:00-04:00",
  clubTimeZone: "America/New_York",
  quote: { currency: "USD", amountMinor: 1200 },
};

describe("club adapters", () => {
  it("quotes a fixture slot, holds, books and cancels it without duplicating requests", async () => {
    const club = createFakeClubAdapter({ clubId: "club_fixture", slots: [slot] });
    const available = { status: "available", slots: [slot] };
    await expect(club.getAvailability(window)).resolves.toEqual(available);
    const held = await club.hold(slot.slotRef, "hold");
    expect(held.status).toBe("held");
    if (held.status !== "held") throw new Error("Fixture slot was not held");
    await expect(club.hold(slot.slotRef, "hold")).resolves.toEqual(held);
    await expect(club.getAvailability(window)).resolves.toEqual({ status: "available", slots: [] });
    await expect(club.book(slot.slotRef, "direct")).resolves.toEqual({ status: "unavailable" });
    const booked = await club.book(held.holdRef, "book");
    expect(booked.status).toBe("booked");
    if (booked.status !== "booked") throw new Error("Fixture hold was not booked");
    await expect(club.book(held.holdRef, "book")).resolves.toEqual(booked);
    await expect(club.book(held.holdRef, "duplicate")).resolves.toEqual({ status: "unavailable" });
    await expect(club.cancel(booked.bookingRef, "cancel")).resolves.toEqual({
      status: "cancelled", bookingRef: booked.bookingRef,
    });
    await expect(club.cancel(booked.bookingRef, "cancel")).resolves.toMatchObject({ status: "cancelled" });
    await expect(club.getAvailability(window)).resolves.toEqual(available);
    await expect(club.book(slot.slotRef, "book")).rejects.toMatchObject({ code: "request_id_conflict" });
  });

  it("handles empty inventory and rejects an invalid window", async () => {
    const club = createFakeClubAdapter({ clubId: "club_fixture", slots: [] });
    await expect(club.getAvailability(window)).resolves.toEqual({ status: "available", slots: [] });
    await expect(club.hold("unknown", "hold")).resolves.toEqual({ status: "unavailable" });
    await expect(club.getAvailability({ ...window, startAt: "" })).rejects.toMatchObject({
      code: "invalid_availability_window",
    });
  });

  it("releases a hold after a failed payment without releasing a subsequent booking", async () => {
    const club = createFakeClubAdapter({ clubId: "club_fixture", slots: [slot] });
    const unavailable = { status: "unavailable" };
    await expect(club.releaseHold("unknown")).resolves.toEqual(unavailable);
    const held = await club.hold(slot.slotRef, "first hold");
    if (held.status !== "held") throw new Error("Fixture slot was not held");
    await expect(club.getAvailability(window)).resolves.toEqual({ status: "available", slots: [] });
    await expect(club.releaseHold(held.holdRef)).resolves.toEqual({ status: "released", holdRef: held.holdRef });
    await expect(club.releaseHold(held.holdRef)).resolves.toEqual(unavailable);
    await expect(club.getAvailability(window)).resolves.toEqual({ status: "available", slots: [slot] });

    const replacement = await club.hold(slot.slotRef, "replacement hold");
    if (replacement.status !== "held") throw new Error("Released slot was not held again");
    await expect(club.book(replacement.holdRef, "book")).resolves.toMatchObject({ status: "booked" });
    await expect(club.releaseHold(replacement.holdRef)).resolves.toEqual(unavailable);
    await expect(club.getAvailability(window)).resolves.toEqual({ status: "available", slots: [] });
  });

  it.each([false, true])("reconciles and deduplicates hold release (lost response: %s)", async (lostResponse) => {
    const club = createFakeClubAdapter({
      clubId: "club_fixture", slots: [slot], ambiguousRequestIds: lostResponse ? ["release"] : [],
    });
    const held = await club.hold(slot.slotRef, "hold");
    if (held.status !== "held") throw new Error("Fixture slot was not held");
    const release = { status: "released", holdRef: held.holdRef };
    const outcome = lostResponse ? { status: "ambiguous", reconciliationRequired: true } : release;
    await expect(club.releaseHold(held.holdRef, "release")).resolves.toEqual(outcome);
    await expect(club.reconcileOperation({ requestId: "release" })).resolves.toEqual(release);
    await expect(club.hold(slot.slotRef, "replacement")).resolves.toMatchObject({ status: "held" });
    await expect(club.releaseHold(held.holdRef, "release")).resolves.toEqual(outcome);
    await expect(club.releaseHold("unknown", "release")).rejects.toMatchObject({ code: "request_id_conflict" });
    await expect(club.getAvailability(window)).resolves.toEqual({ status: "available", slots: [] });
  });

  it("permits direct bookings for providers without holds and reports unsupported capabilities", async () => {
    const club = createFakeClubAdapter({
      clubId: "club_fixture", slots: [slot], capabilities: { holds: false, cancellations: false },
    });
    expect(club.capabilities).toEqual({ bookable: true, holds: false, cancellations: false, webhooks: false });
    await expect(club.hold(slot.slotRef, "hold")).resolves.toEqual({ status: "unsupported" });
    await expect(club.releaseHold("hold_fixture")).resolves.toEqual({ status: "unsupported" });
    await expect(club.book(slot.slotRef, "book")).resolves.toMatchObject({ status: "booked" });
    await expect(club.cancel("booking_fixture", "cancel")).resolves.toEqual({ status: "unsupported" });
    const readOnly = createFakeClubAdapter({ clubId: "read_only", slots: [slot], capabilities: { bookable: false } });
    await expect(readOnly.book(slot.slotRef, "book")).resolves.toEqual({ status: "unsupported" });
  });

  it.each([
    { bookable: false },
    { bookable: false, holds: true, cancellations: true },
  ])("disables booking capabilities for a read-only adapter (%j)", async (capabilities) => {
    const club = createFakeClubAdapter({ clubId: "read_only", slots: [slot], capabilities });
    expect(club.capabilities).toMatchObject({ bookable: false, holds: false, cancellations: false });
    await expect(club.hold(slot.slotRef, "hold")).resolves.toEqual({ status: "unsupported" });
    await expect(club.releaseHold("hold_fixture")).resolves.toEqual({ status: "unsupported" });
    await expect(club.book(slot.slotRef, "book")).resolves.toEqual({ status: "unsupported" });
    await expect(club.cancel("booking_fixture", "cancel")).resolves.toEqual({ status: "unsupported" });
  });

  it.each([
    ["outage", "club_unavailable", true, 300],
    ["timeout", "timeout", false, 5_000],
  ] as const)("reports availability %s through the resilience wrapper", async (availabilityFault, code, retryable, duration) => {
    vi.useFakeTimers();
    const club = createFakeClubAdapter({ clubId: "club_fixture", slots: [slot], availabilityFault });
    const result = club.getAvailability(window);
    const rejected = expect(result).rejects.toMatchObject({ code, retryable, provider: "fake" });
    const settled = vi.fn();
    void result.catch(settled);
    await vi.advanceTimersByTimeAsync(duration - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
  });

  it("reconciles lost hold, booking and cancellation responses without repeating writes", async () => {
    const club = createFakeClubAdapter({
      clubId: "club_fixture", slots: [slot], ambiguousRequestIds: ["hold", "book", "cancel"],
    });
    const ambiguous = { status: "ambiguous", reconciliationRequired: true };
    await expect(club.reconcileOperation({ requestId: "book" })).resolves.toEqual({ status: "not_found" });
    await expect(club.hold(slot.slotRef, "hold")).resolves.toEqual(ambiguous);
    const held = await club.reconcileOperation({ requestId: "hold" });
    if (held.status !== "held") throw new Error("Expected a reconciled hold");
    await expect(club.book(held.holdRef, "book")).resolves.toEqual(ambiguous);
    await expect(club.book(held.holdRef, "book")).resolves.toEqual(ambiguous);
    const booked = await club.reconcileOperation({ requestId: "book" });
    if (booked.status !== "booked") throw new Error("Expected a reconciled booking");
    await expect(club.reconcileOperation({ bookingRef: booked.bookingRef })).resolves.toEqual(booked);
    await expect(club.cancel(booked.bookingRef, "cancel")).resolves.toEqual(ambiguous);
    const cancelled = { status: "cancelled", bookingRef: booked.bookingRef };
    await expect(club.reconcileOperation({ bookingRef: booked.bookingRef })).resolves.toEqual(cancelled);
    await expect(club.reconcileOperation({ requestId: "cancel" })).resolves.toEqual(cancelled);
    await expect(club.reconcileOperation({ requestId: "book" })).resolves.toEqual(booked);
  });

  it("links to the club's booking page without collecting payment or confirming a booking", async () => {
    const deepLinkUrl = "https://CLUB.test:443/path/../book";
    const club = createDeepLinkClubAdapter({ clubId: "club_fixture", deepLinkUrl });
    expect(club).toMatchObject({
      clubId: "club_fixture", provider: "deep_link",
      capabilities: { holds: false, cancellations: false, webhooks: false, bookable: false },
    });
    await expect(club.getAvailability(window)).resolves.toEqual({
      status: "deep_link", deepLinkUrl: "https://club.test/book", collectsPayment: false, providesConfirmation: false,
    });
    await expect(club.hold(slot.slotRef, "hold")).resolves.toEqual({ status: "unsupported" });
    await expect(club.releaseHold("hold_fixture", "release")).resolves.toEqual({ status: "unsupported" });
    await expect(club.book(slot.slotRef, "book")).resolves.toEqual({ status: "unsupported" });
    await expect(club.cancel("booking_fixture", "cancel")).resolves.toEqual({ status: "unsupported" });
    await expect(club.reconcileOperation({ requestId: "book" })).resolves.toEqual({ status: "unsupported" });
  });

  it.each([
    "", "http://club.test", "https://user:pass@club.test", "https://:pass@club.test",
    "https://localhost", "https://court.localhost.", "https://court.local", "https://127.0.0.1",
    "https://0.0.0.0", "https://169.254.169.254", "https://10.0.0.1", "https://172.16.0.1",
    "https://192.168.1.1", "https://100.64.0.1", "https://[::1]", "https://[::]",
    "https://[fd00::1]", "https://[fe80::1]", "https://[::ffff:127.0.0.1]",
  ])("rejects invalid or local booking links (%s)", (deepLinkUrl) => {
    expect(() => createDeepLinkClubAdapter({ clubId: "club_fixture", deepLinkUrl }))
      .toThrow(expect.objectContaining({ code: "invalid_deep_link_url", retryable: false }));
  });
});
