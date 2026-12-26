import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/", "src/client/generated.ts"] },
  ...tseslint.configs.recommended,
);
