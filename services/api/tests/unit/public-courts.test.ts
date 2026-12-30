import { expect, it } from "vitest";
import { checkInBudget, joinBudget } from "../../src/public-court-limits.js";

it("enforces both sliding check-in limits independently without charging a denied attempt", () => {
  const limit = checkInBudget();
  const minute = 60_000;
  expect(limit("player", "first", 14 * minute)).toBe(0);
  expect(limit("player", "first", 15 * minute)).toBe(840);
  for (let i = 1; i < 10; i++) expect(limit("player", String(i), 15 * minute)).toBe(0);
  expect(limit("player", "new", 29 * minute)).toBe(2700);
  expect(limit("other", "first", 29 * minute)).toBe(0);
  expect(limit("player", "new", 74 * minute)).toBe(0);
});

it("limits one actor across runs and restores the allowance on expiry", () => {
  const limit = joinBudget();
  for (let i = 0; i < 20; i++) expect(limit("player", 0)).toBe(0);
  expect(limit("player", 1)).toBe(3600);
  expect(limit("other", 1)).toBe(0);
  expect(limit("player", 3_600_000)).toBe(0);
});
