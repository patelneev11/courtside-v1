import { describe, expect, it } from "vitest";
import { applyElo, confidence, seedRating } from "../../src/compete/elo.js";

describe("ADR 0007 singles Elo", () => {
  it("uses the four pilot seeds and a default", () => {
    expect([3, 3.5, 4, 4.5, 5, null].map(seedRating)).toEqual([1300, 1400, 1500, 1600, 1500, 1500]);
  });

  it("moves equal players by 16 and retains fractional precision for mismatches", () => {
    expect(applyElo(1500, 1500, true)).toEqual([1516, 1484]);
    const [a, b] = applyElo(1300, 1600, true);
    expect(a).toBeCloseTo(1327.168654, 5);
    expect(a + b).toBe(2900);
    expect(applyElo(a, b, false)[0]).not.toBe(Math.round(applyElo(a, b, false)[0] * 100) / 100);
  });

  it("only establishes confidence at the fifth rated match", () => {
    expect([0, 4, 5, 6].map(confidence)).toEqual(["provisional", "provisional", "established", "established"]);
  });
});
