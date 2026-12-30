import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { expect, it } from "vitest";
import next from "../../next.config";
import { config, proxy } from "../proxy";

it("scopes marketing egress and permits its exact inline scripts", async () => {
  const headers = await next.headers!();
  expect(headers).toContainEqual({ source: "/:path*", headers: [
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  ] });
  const policy = headers.find(({ source }) => source === "/")?.headers[0]?.value;
  expect(policy).toContain("img-src 'self' data: https://tile.openstreetmap.org;");
  expect(policy).toContain("connect-src 'self';");
  const scripts = policy?.split(";").find((entry) => entry.includes("script-src"));
  expect(scripts).not.toContain("unsafe-inline");
  const html = readFileSync("public/marketing.html", "utf8");
  for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    expect(scripts).toContain(`'sha256-${createHash("sha256").update(script).digest("base64")}'`);
  }
});

it("nonces Next documents without intercepting the landing, assets or API", () => {
  const testPath = (url: string) => unstable_doesMiddlewareMatch({ config, nextConfig: {}, url });
  for (const url of ["/", "/marketing.html", "/api/v1/auth/session", "/_next/static/main.js"]) expect(testPath(url)).toBe(false);
  for (const url of ["/sign-in", "/public-courts", "/play"]) expect(testPath(url)).toBe(true);
  const url = "https://courtside.test/public-courts";
  const policy = () => proxy(new NextRequest(url)).headers.get("Content-Security-Policy");
  const first = policy();
  expect(first).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+'/);
  expect(first).not.toBe(policy());
});
