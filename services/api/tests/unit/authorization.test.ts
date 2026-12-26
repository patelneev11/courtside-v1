import { expect, it } from "vitest";
import { requireRole } from "../../src/middleware/auth.js";

it("requires the requested role without an implicit administrator bypass", () => {
  expect(() => requireRole(["player", "admin"], "player")).not.toThrow();
  expect(() => requireRole(["admin"], "coach")).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
  expect(() => requireRole([], "player")).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
});
