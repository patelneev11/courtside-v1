import { afterEach, expect, it, vi } from "vitest";
import { hasSession, signIn, signUp } from "@/lib/auth";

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
