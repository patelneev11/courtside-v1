const { existsSync } = require("node:fs");
const { resolve } = require("node:path");
const { compilerOptions } = require("./tsconfig.json");

exports.uiPaths = Object.fromEntries(
  Object.entries(compilerOptions.paths).map(([name, paths]) => [
    name,
    paths.map((path) => resolve(__dirname, path)).find((path) => existsSync(path)),
  ]),
);
