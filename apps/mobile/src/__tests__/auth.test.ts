import { Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, getSession, signIn, signOut, signUp } from "../api/auth";

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

const credentials = { email: "casey@example.com", password: "tennis-password" };
const details = { ...credentials, name: "Casey Lee", role: "coach" } as const;
const user = { id: "user-1", name: details.name, email: details.email, role: details.role };
const session = { user, token: "test-session" };
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.mocked(Platform).OS = "ios";
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("EXPO_PUBLIC_API_URL", "");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fetchMock.mockReset();
});

describe("Foundation auth API", () => {
  it("registers a player or coach via the JSON sign-up route", async () => {
    fetchMock.mockResolvedValue(Response.json(session, { status: 201 }));
    await expect(signUp(details)).resolves.toEqual(session);
    expect(fetchMock).toHaveBeenCalledWith("http://localhost:4000/api/v1/auth/sign-up", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(details),
    });
  });

  it("posts sign-in credentials to the configured API host", async () => {
    vi.mocked(Platform).OS = "android";
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://sandbox.example.com/");
    fetchMock.mockResolvedValue(Response.json(session));
    await expect(signIn(credentials)).resolves.toEqual(session);
    expect(fetchMock).toHaveBeenCalledWith("https://sandbox.example.com/api/v1/auth/sign-in", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(credentials),
    });
  });

  it.each([
    ["android", "10.0.2.2"],
    ["ios", "localhost"],
    ["web", "localhost"],
  ] as const)("defaults to %s's local API host", async (platform, host) => {
    vi.mocked(Platform).OS = platform;
    vi.stubEnv("EXPO_PUBLIC_API_URL", undefined);
    fetchMock.mockResolvedValue(Response.json(session));
    await expect(signIn(credentials)).resolves.toEqual(session);
    expect(fetchMock).toHaveBeenCalledWith(`http://${host}:4000/api/v1/auth/sign-in`, expect.anything());
  });

  it("looks up the session with Bearer auth and keeps the existing token if omitted", async () => {
    fetchMock.mockResolvedValue(Response.json({ user }));
    await expect(getSession(session.token)).resolves.toEqual(session);
    expect(fetchMock).toHaveBeenCalledWith("http://localhost:4000/api/v1/auth/session", {
      method: "GET", headers: { Accept: "application/json", Authorization: "Bearer test-session" },
    });
  });

  it.each([
    "https://api.example.com",
    "http://localhost:4000",
    "http://127.0.0.1:4000",
    "http://[::1]:4000",
    "http://10.0.2.2:4000",
  ])("allows auth requests to %s", async (baseUrl) => {
    vi.stubEnv("EXPO_PUBLIC_API_URL", baseUrl);
    fetchMock.mockResolvedValue(Response.json(session));
    await expect(signIn(credentials)).resolves.toEqual(session);
    expect(fetchMock).toHaveBeenCalledWith(`${baseUrl}/api/v1/auth/sign-in`, expect.anything());
  });

  it.each([
    "http://api.example.com",
    "http://localhost.api.example.com",
    "ws://api.example.com",
  ])("rejects %s before sending a password or bearer token", async (baseUrl) => {
    vi.stubEnv("EXPO_PUBLIC_API_URL", baseUrl);
    const error = { code: "INVALID_API_URL", message: expect.stringContaining("HTTPS") };
    await expect(signIn(credentials)).rejects.toMatchObject(error);
    await expect(getSession(session.token)).rejects.toMatchObject(error);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("signs out using Bearer auth and accepts an empty response", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(signOut(session.token)).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith("http://localhost:4000/api/v1/auth/sign-out", {
      method: "POST", headers: { Accept: "application/json", Authorization: "Bearer test-session" },
    });
  });

  it("exposes the HTTP status, stable code, message and field errors", async () => {
    const error = {
      code: "EMAIL_TAKEN", message: "Could not create your account.", fieldErrors: { email: ["Already registered."] },
    };
    fetchMock.mockResolvedValue(Response.json(error, { status: 409 }));
    await expect(signUp(details)).rejects.toBeInstanceOf(ApiError);
    fetchMock.mockResolvedValue(Response.json(error, { status: 409 }));
    await expect(signUp(details)).rejects.toMatchObject({ status: 409, ...error });
  });

  it("returns a typed failure for missing error JSON and network failures", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    await expect(signIn(credentials)).rejects.toMatchObject({ status: 503, code: "REQUEST_FAILED", fieldErrors: {} });
    await expect(signIn(credentials)).rejects.toMatchObject({ status: 0, code: "NETWORK_ERROR", fieldErrors: {} });
  });

  it("does not accept an empty or malformed successful session", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    fetchMock.mockResolvedValueOnce(Response.json({ token: "test-session", user: {} }));
    await expect(signIn(credentials)).rejects.toMatchObject({ status: 204, code: "INVALID_SESSION" });
    await expect(signIn(credentials)).rejects.toMatchObject({ status: 200, code: "INVALID_SESSION" });
  });
});
