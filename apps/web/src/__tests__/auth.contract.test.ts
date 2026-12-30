import { afterEach, expect, it, vi } from "vitest";
import { completeGoogleSignUp, hasSession, signIn, signUp, startGoogleLink, startGoogleSignIn, takeGoogleReturnTo } from "@/lib/auth";

function mockFetch(...responses: Response[]) {
  const mock = vi.fn<typeof fetch>();
  for (const response of responses) mock.mockImplementationOnce(async () => response);
  vi.stubGlobal("fetch", mock);
  return mock;
}

const sent = ([url, init]: Parameters<typeof fetch>) => ({
  url, method: init?.method, headers: init?.headers, body: init?.body && JSON.parse(init.body as string),
});

afterEach(() => vi.unstubAllGlobals());

it("sends the SignupInput fields", async () => {
  const mock = mockFetch(Response.json({}, { status: 201 }));
  const input = { name: "Sam", email: "coach@example.test", password: "correct horse battery", role: "coach" as const, dateOfBirth: "1990-05-01" };
  await signUp(input);
  expect(sent(mock.mock.calls[0])).toEqual({
    url: "/api/v1/auth/signup", method: "POST", headers: { "Content-Type": "application/json" }, body: input,
  });
});

it("fetches a CSRF token, then logs in with the cookie transport", async () => {
  const mock = mockFetch(Response.json({ csrfToken: "token" }), Response.json({ transport: "cookie", session: {} }));
  await signIn("player@example.test", "correct horse battery");
  expect(mock.mock.calls[0][0]).toBe("/api/v1/auth/csrf");
  expect(sent(mock.mock.calls[1])).toEqual({
    url: "/api/v1/auth/login", method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": "token" },
    body: { email: "player@example.test", password: "correct horse battery", transport: "cookie" },
  });
});

it.each([404, 429])("does not log in when the CSRF request returns %i", async (status) => {
  const mock = mockFetch(Response.json({ error: { code: "RATE_LIMITED" } }, { status }));
  await expect(signIn("player@example.test", "correct horse battery")).rejects.toMatchObject({ code: "RATE_LIMITED" });
  expect(mock).toHaveBeenCalledTimes(1);
});

it("treats only UNAUTHENTICATED as signed out", async () => {
  const error = (code: string, status: number) => Response.json({ error: { code } }, { status });
  mockFetch(error("UNAUTHENTICATED", 401), error("SERVICE_UNAVAILABLE", 503));
  await expect(hasSession()).resolves.toBe(false);
  await expect(hasSession()).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
});

const googleInput = { role: "player", dateOfBirth: "2005-01-02", acceptedTerms: true, termsVersion: "v1" } as const;

it("completes Google registration with both cookies, bootstrap CSRF, and no client token", async () => {
  const result = { transport: "cookie", session: { account: { isMinor: true } } };
  const mock = mockFetch(Response.json({ csrfToken: "token" }), Response.json(result, { status: 201 }));
  await expect(completeGoogleSignUp({ ...googleInput, name: "Sam" })).resolves.toEqual(result);
  expect(mock.mock.calls[0]).toEqual(["/api/v1/auth/csrf", { credentials: "include" }]);
  expect(sent(mock.mock.calls[1])).toEqual({
    url: "/api/v1/auth/google/complete", method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": "token" },
    body: { ...googleInput, name: "Sam", transport: "cookie" },
  });
  expect(mock.mock.calls[1][1]?.credentials).toBe("include");
});

it("does not complete Google registration if CSRF bootstrap fails", async () => {
  const mock = mockFetch(Response.json({ error: { code: "RATE_LIMITED" } }, { status: 429 }));
  await expect(completeGoogleSignUp(googleInput)).rejects.toMatchObject({ code: "RATE_LIMITED" });
  expect(mock).toHaveBeenCalledTimes(1);
});

it.each([
  [undefined, "/home"],
  ["/book?tab=coaches&city=Chicago", "/book?tab=coaches&city=Chicago"],
  ["https://evil.example", "/home"],
  ["//evil.example", "/home"],
  ["/%2Fevil.example", "/home"],
  ["/sign-in", "/home"],
  ["/analytics%2Fhistory", "/home"],
  ["/analytics%5Chistory", "/home"],
  ["/analytics%252Fhistory", "/home"],
  ["/profile-other", "/home"],
  ["/book?q=%0a", "/home"],
  ["/public-courts/../api/v1/auth/logout", "/home"],
  [["/book", "/play"], "/home"],
])("navigates to Google start with a safe return path: %j", (requested, expected) => {
  const assign = vi.fn();
  const { sessionStorage, location: { origin } } = window;
  try {
    vi.stubGlobal("window", { location: { assign, origin }, sessionStorage });
    startGoogleSignIn(requested);
    expect(assign).toHaveBeenCalledOnce();
    const url = new URL(assign.mock.calls[0][0]);
    expect(url.origin).toBe(origin);
    expect(url.pathname).toBe("/api/v1/auth/google/start");
    expect([...url.searchParams]).toEqual([["returnTo", expected]]);
    expect(takeGoogleReturnTo("//evil.example")).toBe(expected);
    expect(takeGoogleReturnTo()).toBe("/home");
  } finally {
    sessionStorage.clear();
  }
});

it.each([true, false])("uses session CSRF and only navigates to the Google authorization endpoint (%s)", async (approved) => {
  const assign = vi.fn();
  vi.stubGlobal("window", { location: { assign } });
  const authorizationUrl = approved
    ? "https://accounts.google.com/o/oauth2/v2/auth?state=test" : "https://example.test/o/oauth2/v2/auth";
  const fetch = mockFetch(Response.json({ csrfToken: "session-token" }), Response.json({ authorizationUrl }));
  if (approved) {
    await startGoogleLink("/profile");
    expect(assign).toHaveBeenCalledExactlyOnceWith(authorizationUrl);
  } else {
    await expect(startGoogleLink("/profile")).rejects.toMatchObject({ code: "GOOGLE_LINK_FAILED" });
    expect(assign).not.toHaveBeenCalled();
  }
  expect(fetch.mock.calls[0]).toEqual(["/api/v1/auth/session", { credentials: "include", cache: "no-store" }]);
  expect(fetch.mock.calls[1][1]?.credentials).toBe("include");
  expect(sent(fetch.mock.calls[1])).toEqual({
    url: "/api/v1/auth/google/link/start", method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": "session-token" }, body: { returnTo: "/profile" },
  });
});
