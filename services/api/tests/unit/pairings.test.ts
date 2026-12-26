import { expect, it } from "vitest";
import { roundRobin } from "../../src/compete/pairings.js";

it("rotates opponents and byes without duplicating players within a week", () => {
  expect(roundRobin([], 1)).toEqual([]);
  expect(roundRobin(["A"], 1)).toEqual([]);
  const rounds = [1, 2, 3].map((week) => roundRobin(["C", "A", "B"], week));
  expect(rounds.map((pairs) => pairs.map((pair) => pair.sort().join("")))).toEqual([["BC"], ["AC"], ["AB"]]);
});
