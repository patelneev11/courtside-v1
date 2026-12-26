// @vitest-environment node
import { Auth } from "@auth/core";
import Credentials from "@auth/core/providers/credentials";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { signIn } from "@/lib/auth";

const origin = "http://localhost:3000";
const cookies = new Map<string, string>();

async function api(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("cookie", [...cookies].map(([name, value]) => `${name}=${value}`).join("; "));
  const response = await Auth(new Request(new URL(path, origin), { ...init, headers }), {
    basePath: "/api/v1/auth",
    secret: "test-only-secret",
    trustHost: true,
    logger: { error: () => {} },
    providers: [
      Credentials({
        credentials: { email: {}, password: {} },
        authorize: ({ email, password }) =>
          password === "correct horse" ? { id: "1", email: String(email) } : null,
      }),
    ],
  });
  for (const cookie of response.headers.getSetCookie()) {
    const [name, value] = cookie.split(";")[0].split("=");
    cookies.set(name, value);
  }
  return response;
}

beforeEach(() => {
  cookies.clear();
  vi.stubGlobal("window", { location: { href: `${origin}/sign-in` } });
  vi.stubGlobal("fetch", api);
});

afterEach(() => vi.unstubAllGlobals());

it("establishes a session against a real Auth.js handler", async () => {
  await signIn("player@example.test", "correct horse");
  const session = await (await api("/api/v1/auth/session")).json();
  expect(session.user.email).toBe("player@example.test");
});

it("reports the Auth.js error code for bad credentials", async () => {
  await expect(signIn("player@example.test", "wrong")).rejects.toMatchObject({ code: "CredentialsSignin" });
  expect(await (await api("/api/v1/auth/session")).json()).toBeNull();
});
