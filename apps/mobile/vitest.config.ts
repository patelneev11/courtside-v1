import { defineConfig } from "vitest/config";
import { uiPaths } from "./ui-paths.cjs";

export default defineConfig({
  esbuild: { jsx: "automatic" },
  resolve: { alias: { ...uiPaths, "react-native": "react-native-web" } },
  test: { environment: "jsdom" },
});
