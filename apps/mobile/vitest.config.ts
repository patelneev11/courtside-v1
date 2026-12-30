import { createRequire } from "node:module";
import { defineConfig } from "vitest/config";

const resolve = createRequire(import.meta.url).resolve;

export default defineConfig({
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: {
      "react/jsx-dev-runtime": resolve("react/jsx-dev-runtime"),
      "react/jsx-runtime": resolve("react/jsx-runtime"),
      react: resolve("react"),
      "react-native": resolve("react-native-web"),
    },
  },
  test: {
    setupFiles: "./src/__tests__/setup.ts", environment: "jsdom", server: { deps: { inline: [/@courtside\/ui/] } } },
});
