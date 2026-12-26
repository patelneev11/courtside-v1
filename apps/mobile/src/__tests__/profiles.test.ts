import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCoachProfile, getEntitlements, getPlayerProfile, upsertCoachProfile, upsertPlayerProfile } from "../api/profiles";

const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("profile API", () => {
  const token = "test-token";
  const player = { userId: "player", homeZip: "02139", ratingConfidence: "provisional" };
  const coach = { userId: "coach", displayName: "Coach", isPublic: false };

  it.each([
    [getPlayerProfile, "player", player],
    [getCoachProfile, "coach", coach],
  ] as const)("loads the requested owner profile", async (getProfile, role, result) => {
    fetchMock.mockResolvedValueOnce(Response.json(result));
    await expect(getProfile(token)).resolves.toEqual(result);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining(`/api/v1/profiles/${role}/me`), expect.objectContaining({
      method: "GET", headers: { Accept: "application/json", Authorization: "Bearer test-token" },
    }));
  });

  it("writes only editable profile fields to the corresponding endpoint", async () => {
    const playerInput = { homeZip: "02139", provisionalSkillBand: "3.5" } as const;
    const coachInput = { displayName: "Coach", isPublic: false };
    fetchMock.mockResolvedValueOnce(Response.json(player, { status: 201 }));
    fetchMock.mockResolvedValueOnce(Response.json(coach));
    await expect(upsertPlayerProfile(token, playerInput)).resolves.toEqual(player);
    await expect(upsertCoachProfile(token, coachInput)).resolves.toEqual(coach);
    for (const [role, body] of [["player", playerInput], ["coach", coachInput]]) {
      expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining(`/api/v1/profiles/${role}/me`), expect.objectContaining({
        method: "PUT",
        headers: { Accept: "application/json", Authorization: "Bearer test-token", "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }));
    }
  });

  it("returns empty entitlements without inferring a membership", async () => {
    const body = { playerMembership: null, coachMembership: null, grantedEntitlements: [] };
    fetchMock.mockResolvedValueOnce(Response.json(body));
    await expect(getEntitlements(token)).resolves.toEqual(body);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/v1/me/entitlements"), expect.objectContaining({ method: "GET" }));
  });

  it("preserves the error code, details and request ID for a missing profile", async () => {
    const error = { code: "PROFILE_NOT_FOUND", message: "Profile not found", details: {}, requestId: "req-1" };
    fetchMock.mockResolvedValueOnce(Response.json({ error }, { status: 404 }));
    await expect(getPlayerProfile(token)).rejects.toMatchObject({ ...error, status: 404, name: "ApiError" });
  });
});
