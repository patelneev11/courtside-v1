import { describe, expect, it } from "vitest";
import { createDeepLinkClubAdapter, createFakeClubAdapter } from "../src/index.js";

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

  it("permits direct bookings for providers without holds and reports unsupported capabilities", async () => {
    const club = createFakeClubAdapter({
      clubId: "club_fixture", slots: [slot], capabilities: { holds: false, cancellations: false },
    });
    expect(club.capabilities).toEqual({ bookable: true, holds: false, cancellations: false, webhooks: false });
    await expect(club.hold(slot.slotRef, "hold")).resolves.toEqual({ status: "unsupported" });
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
    await expect(club.book(slot.slotRef, "book")).resolves.toEqual({ status: "unsupported" });
    await expect(club.cancel("booking_fixture", "cancel")).resolves.toEqual({ status: "unsupported" });
  });

  it("links to the club's booking page without collecting payment or confirming a booking", async () => {
    const deepLinkUrl = "https://club.test/book";
    const club = createDeepLinkClubAdapter({ clubId: "club_fixture", deepLinkUrl });
    expect(club).toMatchObject({
      clubId: "club_fixture", provider: "deep_link",
      capabilities: { holds: false, cancellations: false, webhooks: false, bookable: false },
    });
    await expect(club.getAvailability(window)).resolves.toEqual({
      status: "deep_link", deepLinkUrl, collectsPayment: false, providesConfirmation: false,
    });
    await expect(club.hold(slot.slotRef, "hold")).resolves.toEqual({ status: "unsupported" });
    await expect(club.book(slot.slotRef, "book")).resolves.toEqual({ status: "unsupported" });
    await expect(club.cancel("booking_fixture", "cancel")).resolves.toEqual({ status: "unsupported" });
    expect(() => createDeepLinkClubAdapter({ clubId: "club_fixture", deepLinkUrl: "" })).toThrow(TypeError);
  });
});
