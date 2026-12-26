import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cancelBooking, createBooking, getBooking, getClubAvailability, listBookings, listClubs } from "../api/bookings";

const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("booking API", () => {
  const token = "test-token";
  const emptyPage = { items: [], nextCursor: null };
  const bearerHeaders = { Accept: "application/json", Authorization: "Bearer test-token" };

  it("lists clubs with the contract filters and an opaque cursor", async () => {
    const clubs = { items: [{ id: "club", bookingMode: "external_link" }], nextCursor: "more" };
    fetchMock.mockResolvedValueOnce(Response.json(clubs));
    await expect(listClubs(token, { city: "New York", state: "NY", cursor: "a+/=", limit: 10 })).resolves.toEqual(clubs);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/v1/clubs?city=New%20York&state=NY&cursor=a%2B%2F%3D&limit=10"),
      expect.objectContaining({ method: "GET", headers: bearerHeaders }));
  });

  it("requests the exact availability time window and returns empty pages", async () => {
    const startsAt = "2027-01-02T08:00:00-05:00";
    const endsAt = "2027-01-02T18:00:00-05:00";
    fetchMock.mockResolvedValueOnce(Response.json(emptyPage));
    fetchMock.mockResolvedValueOnce(Response.json(emptyPage));
    await expect(getClubAvailability(token, "club", { startsAt, endsAt })).resolves.toEqual(emptyPage);
    await expect(listBookings(token)).resolves.toEqual(emptyPage);
    expect(fetchMock).toHaveBeenNthCalledWith(1, expect.stringContaining(
      `/api/v1/clubs/club/availability?startsAt=${encodeURIComponent(startsAt)}&endsAt=${encodeURIComponent(endsAt)}`),
    expect.objectContaining({ method: "GET", headers: bearerHeaders }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, expect.stringMatching(/\/api\/v1\/bookings$/),
      expect.objectContaining({ method: "GET", headers: bearerHeaders }));
  });

  it("preserves the booking status and sends idempotency keys for create and cancel", async () => {
    const input = { kind: "court", clubId: "club", slotRef: "opaque+slot/ref" } as const;
    const booking = { id: "booking", item: input, status: "pending" };
    const cancelled = { ...booking, status: "cancellation_pending" };
    fetchMock.mockResolvedValueOnce(Response.json(booking, { status: 201 }));
    fetchMock.mockResolvedValueOnce(Response.json(booking));
    fetchMock.mockResolvedValueOnce(Response.json(cancelled));
    await expect(createBooking(token, input, "create-key")).resolves.toEqual(booking);
    await expect(getBooking(token, "booking")).resolves.toEqual(booking);
    await expect(cancelBooking(token, "booking", "cancel-key")).resolves.toEqual(cancelled);
    expect(fetchMock).toHaveBeenNthCalledWith(1, expect.stringMatching(/\/api\/v1\/bookings$/), expect.objectContaining({
      method: "POST", body: JSON.stringify(input),
      headers: { ...bearerHeaders, "Content-Type": "application/json", "Idempotency-Key": "create-key" },
    }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, expect.stringContaining("/api/v1/bookings/booking"),
      expect.objectContaining({ method: "GET", headers: bearerHeaders }));
    expect(fetchMock).toHaveBeenNthCalledWith(3, expect.stringContaining("/api/v1/bookings/booking/cancel"),
      expect.objectContaining({ method: "POST", headers: { ...bearerHeaders, "Idempotency-Key": "cancel-key" } }));
  });

  it("surfaces provider conflicts without implying a successful cancellation", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({
      error: { code: "CANCELLATION_NOT_ALLOWED", message: "Cancellation not allowed" },
    }, { status: 409 }));
    await expect(cancelBooking(token, "booking", "key")).rejects.toMatchObject({
      status: 409, code: "CANCELLATION_NOT_ALLOWED",
    });
  });
});
