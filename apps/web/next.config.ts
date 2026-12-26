import type { NextConfig } from "next";

const apiUrl = process.env.API_URL || "http://localhost:3001";

// Same-origin /api/v1 keeps the Auth.js cookies first-party.
const config: NextConfig = {
  async rewrites() {
    return [{ source: "/api/v1/:path*", destination: `${apiUrl}/api/v1/:path*` }];
  },
};

export default config;
