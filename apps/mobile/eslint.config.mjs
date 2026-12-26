import tseslint from "typescript-eslint";

export default [
  { ignores: ["dist/", ".expo/"] },
  ...tseslint.configs.recommended,
  {
    files: ["**/*.cjs"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
];
