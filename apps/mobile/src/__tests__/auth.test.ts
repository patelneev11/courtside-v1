import { Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, getSession, signIn, signOut, signUp } from "../api/auth";
import { cookieSession } from "../api/client";
import { account, apiError, dateOfBirth, login, session } from "./auth-fixtures";
import { logoutPending, setLogoutPending } from "../api/pending-logout";

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

const credentials = { email: "casey@example.com", password: "tennis-password" };
const details = { ...credentials, name: account.name ?? "", role: "coach", dateOfBirth } as const;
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
  vi.useRealTimers();
});

describe("Foundation auth API", () => {
  it("registers a player or coach via the JSON sign-up route", async () => {
    fetchMock.mockResolvedValue(Response.json(account, { status: 201 }));
    await expect(signUp(details)).resolves.toEqual(account);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("http://localhost:3001/api/v1/auth/signup", {
      signal: expect.any(AbortSignal),
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(details),
    });
  });

  it("posts sign-in credentials to the configured API host", async () => {
    vi.mocked(Platform).OS = "android";
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://sandbox.example.com/");
    fetchMock.mockResolvedValue(Response.json(login));
    await expect(signIn(credentials)).resolves.toEqual(login);
    expect(fetchMock).toHaveBeenCalledWith("https://sandbox.example.com/api/v1/auth/login", {
      signal: expect.any(AbortSignal),
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ ...credentials, transport: "bearer" }),
    });
  });

  it.each([
    ["android", "http://10.0.2.2:3001"],
    ["ios", "http://localhost:3001"],
  ] as const)("defaults to %s's local API base", async (platform, base) => {
    vi.mocked(Platform).OS = platform;
    vi.stubEnv("EXPO_PUBLIC_API_URL", undefined);
    fetchMock.mockResolvedValue(Response.json(login));
    await expect(signIn(credentials)).resolves.toEqual(login);
    expect(fetchMock).toHaveBeenCalledWith(`${base}/api/v1/auth/login`, expect.anything());
  });

  it.each([window.location.origin, "http://127.0.0.1:8081", "https://app.example.com"])(
    "signs in on the web origin %s with a CSRF token and cookie, never a bearer token", async (origin) => {
      vi.mocked(Platform).OS = "web";
      vi.stubEnv("EXPO_PUBLIC_API_URL", undefined);
      vi.stubGlobal("window", { location: { origin } });
      fetchMock.mockResolvedValueOnce(Response.json({ csrfToken: "boot" }));
      fetchMock.mockResolvedValueOnce(Response.json({ transport: "cookie", session: { ...session, csrfToken: "c" } }));
      await expect(signIn(credentials)).resolves.toMatchObject({ accessToken: cookieSession, session });
      expect(fetchMock.mock.calls[0]![0]).toBe(`${origin}/api/v1/auth/csrf`);
      expect(fetchMock).toHaveBeenLastCalledWith(`${origin}/api/v1/auth/login`, expect.objectContaining({
        credentials: "include", body: JSON.stringify({ ...credentials, transport: "cookie" }),
        headers: { Accept: "application/json", "Content-Type": "application/json", "X-CSRF-Token": "boot" },
      }));
    });

  it("holds a bearer token in memory when a cross-site API never gets its CSRF cookie back", async () => {
    vi.mocked(Platform).OS = "web";
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api.other.example");
    fetchMock.mockResolvedValueOnce(Response.json({ csrfToken: "boot" }))
      .mockResolvedValueOnce(apiError("CSRF_INVALID", 403))
      .mockResolvedValueOnce(Response.json(login));
    await expect(signIn(credentials)).resolves.toEqual(login);
    expect(fetchMock).toHaveBeenLastCalledWith("https://api.other.example/api/v1/auth/login", expect.objectContaining({
      body: JSON.stringify({ ...credentials, transport: "bearer" }),
      headers: { Accept: "application/json", "Content-Type": "application/json" },
    }));
  });

  it("drops a pending sign-out once another tab clears the shared marker", () => {
    vi.mocked(Platform).OS = "web";
    const stored = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: {
      setItem: (key: string, value: string) => stored.set(key, value),
      getItem: (key: string) => stored.get(key) ?? null,
      removeItem: (key: string) => stored.delete(key),
    } });
    setLogoutPending(true);
    expect(logoutPending()).toBe(true);
    stored.clear();
    expect(logoutPending()).toBe(false);
  });

  it("refuses cleartext loopback outside development builds", async () => {
    vi.stubGlobal("__DEV__", false);
    vi.stubEnv("EXPO_PUBLIC_API_URL", "http://localhost:4000");
    await expect(signIn(credentials)).rejects.toMatchObject({ code: "INVALID_API_URL" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a default non-loopback HTTP web origin before sending credentials", async () => {
    vi.mocked(Platform).OS = "web";
    vi.stubEnv("EXPO_PUBLIC_API_URL", undefined);
    vi.stubGlobal("window", { location: { origin: "http://app.example.com" } });
    const error = { code: "INVALID_API_URL" };
    await expect(signIn(credentials)).rejects.toMatchObject(error);
    await expect(getSession(login.accessToken)).rejects.toMatchObject(error);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("looks up the session with Bearer auth without expecting a credential in the response", async () => {
    fetchMock.mockResolvedValue(Response.json(session));
    await expect(getSession(login.accessToken)).resolves.toEqual(session);
    expect(fetchMock).toHaveBeenCalledWith("http://localhost:3001/api/v1/auth/session", {
      signal: expect.any(AbortSignal),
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
    fetchMock.mockResolvedValue(Response.json(login));
    await expect(signIn(credentials)).resolves.toEqual(login);
    expect(fetchMock).toHaveBeenCalledWith(`${baseUrl}/api/v1/auth/login`, expect.anything());
  });

  it.each([
    "http://api.example.com",
    "http://localhost.api.example.com",
    "ws://api.example.com",
  ])("rejects %s before sending a password or bearer token", async (baseUrl) => {
    vi.stubEnv("EXPO_PUBLIC_API_URL", baseUrl);
    const error = { code: "INVALID_API_URL", message: expect.stringContaining("HTTPS") };
    await expect(signIn(credentials)).rejects.toMatchObject(error);
    await expect(getSession(login.accessToken)).rejects.toMatchObject(error);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("signs out using Bearer auth and accepts an empty response", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(signOut(login.accessToken)).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith("http://localhost:3001/api/v1/auth/logout", {
      signal: expect.any(AbortSignal),
      method: "POST", headers: { Accept: "application/json", Authorization: "Bearer test-session" },
    });
  });

  it("rejects non-204 logout even if the HTTP status is successful", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ status: "ok" }));
    fetchMock.mockResolvedValueOnce(apiError("FORBIDDEN", 403));
    fetchMock.mockResolvedValueOnce(apiError("UNAVAILABLE", 503));
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    await expect(signOut(login.accessToken)).rejects.toMatchObject({ status: 200, code: "INVALID_LOGOUT" });
    await expect(signOut(login.accessToken)).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    await expect(signOut(login.accessToken)).rejects.toMatchObject({ status: 503, code: "UNAVAILABLE" });
    await expect(signOut(login.accessToken)).rejects.toMatchObject({ status: 0, code: "NETWORK_ERROR" });
  });

  it("exposes the HTTP status, stable code, message and nested diagnostic details", async () => {
    const diagnostics = { fieldErrors: { email: ["Malformed"] } };
    fetchMock.mockResolvedValue(apiError("VALIDATION_ERROR", 400, diagnostics));
    const request = signUp(details);
    await expect(request).rejects.toBeInstanceOf(ApiError);
    await expect(request).rejects.toMatchObject({
      status: 400, code: "VALIDATION_ERROR", message: "Untrusted server diagnostic", details: diagnostics, requestId: "req-1",
    });
  });

  it("returns a typed failure for missing error JSON and network failures", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    await expect(signIn(credentials)).rejects.toMatchObject({ status: 503, code: "REQUEST_FAILED", details: {} });
    await expect(signIn(credentials)).rejects.toMatchObject({ status: 0, code: "NETWORK_ERROR", details: {} });
  });

  it("does not accept an empty or malformed successful session", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    fetchMock.mockResolvedValueOnce(Response.json({ transport: "cookie", session }));
    await expect(signIn(credentials)).rejects.toMatchObject({ status: 204, code: "INVALID_SESSION" });
    await expect(signIn(credentials)).rejects.toMatchObject({ status: 200, code: "INVALID_SESSION" });
  });

  it.each(["fetch", "response body"])("aborts a stalled %s and returns a timeout", async (stage) => {
    vi.useFakeTimers();
    const response = Response.json(login);
    vi.spyOn(response, "json").mockReturnValue(new Promise(() => {}));
    fetchMock.mockReturnValue(stage === "fetch" ? new Promise(() => {}) : Promise.resolve(response));
    const assertion = expect(signIn(credentials)).rejects.toMatchObject({ status: 0, code: "REQUEST_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
});
