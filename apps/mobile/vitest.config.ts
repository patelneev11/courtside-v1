import { createRequire } from "node:module";
import { defineConfig } from "vitest/config";
import { uiPaths } from "./ui-paths.cjs";

const resolve = createRequire(import.meta.url).resolve;

export default defineConfig({
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: {
      ...uiPaths,
      "react/jsx-dev-runtime": resolve("react/jsx-dev-runtime"),
      "react/jsx-runtime": resolve("react/jsx-runtime"),
      react: resolve("react"),
      "react-native": resolve("react-native-web"),
    },
  },
  test: { environment: "jsdom" },
});
