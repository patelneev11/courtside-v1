import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { NextConfig } from "next";
import { contentSecurityPolicy } from "./src/lib/content-security-policy";

const apiUrl = process.env.API_URL || "http://localhost:3001";

// Same-origin /api/v1 keeps the auth cookies first-party.
const config: NextConfig = {
  async headers() {
    const html = readFileSync(new URL("./public/marketing.html", import.meta.url), "utf8");
    const scriptHashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
      .map(([, script]) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`);
    const marketing = { key: "Content-Security-Policy", value: contentSecurityPolicy(scriptHashes) };
    return [
      { source: "/:path*", headers: [{ key: "Referrer-Policy", value: "strict-origin-when-cross-origin" }] },
      { source: "/", headers: [marketing] },
      { source: "/marketing.html", headers: [marketing] },
    ];
  },
  async rewrites() {
    return [
      { source: "/", destination: "/marketing.html" },
      { source: "/api/v1/:path*", destination: `${apiUrl}/api/v1/:path*` },
    ];
  },
};

export default config;
