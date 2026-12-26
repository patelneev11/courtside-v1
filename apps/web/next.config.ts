import type { NextConfig } from "next";

const apiUrl = process.env.API_URL || "http://localhost:3001";

// Same-origin /api/v1 keeps the auth cookies first-party.
const config: NextConfig = {
  async redirects() {
    return [{ source: "/", destination: "/sign-in", permanent: false }];
  },
  async rewrites() {
    return [{ source: "/api/v1/:path*", destination: `${apiUrl}/api/v1/:path*` }];
  },
};

export default config;
