import { readFileSync } from "node:fs";

export const openApi: unknown = JSON.parse(readFileSync(new URL("../openapi/openapi.json", import.meta.url), "utf8"));
