import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": path("./src"),
      // Source, not dist: CI tests before it builds.
      "@courtside/ui/tokens": path("../../packages/ui/src/tokens/index.ts"),
      "@courtside/ui/web": path("../../packages/ui/src/web/index.tsx"),
    },
  },
  test: { environment: "jsdom" },
});
