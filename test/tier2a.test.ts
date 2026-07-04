import { describe, it, expect } from "vitest";
import { faithfulAnswer, parseValue, combine } from "../src/tier2/faithfulConsumer";
import { runTier2a, TIER2A_SCENARIO } from "../src/tier2/tier2a";

const s = TIER2A_SCENARIO;
const v1Contents = s.artifacts.map((a) => a.v1);

describe("Tier 2a — faithful consumer", () => {
  it("parses the integer out of an artifact's content", () => {
    expect(parseValue("counter = 3")).toBe(3);
    expect(parseValue("counter = -7")).toBe(-7);
  });

  it("combines by summation", () => {
    expect(combine([1, 2, 3, 4, 5])).toBe(15);
  });

  it("coherent input (all v1) passes the check", () => {
    expect(faithfulAnswer(v1Contents)).toBe(s.groundTruth);
    expect(s.checkAnswer(faithfulAnswer(v1Contents))).toBe(true);
  });

  it("incoherent input (any v1→v2 mix) fails the check", () => {
    // Flip each single artifact to v2 in turn; every mix must fail.
    for (let i = 0; i < s.artifacts.length; i++) {
      const mixed = s.artifacts.map((a, j) => (j === i ? a.v2 : a.v1));
      expect(s.checkAnswer(faithfulAnswer(mixed))).toBe(false);
    }
    // And the fully-drifted (coherent-at-v2) read is still wrong vs the pinned truth.
    expect(s.checkAnswer(faithfulAnswer(s.artifacts.map((a) => a.v2)))).toBe(false);
  });
});

describe("Tier 2a — runner sanity", () => {
  // Small K keeps the test fast; the pinned invariant is deterministic anyway.
  const params = { taskDurationSec: 120, trials: 500, seed: 42, rates: [1, 10, 20] };

  it("pinned arm error is 0 at every rate (⚠ else the harness, not the model, is broken)", async () => {
    const results = await runTier2a(params);
    for (const r of results) {
      expect(r.pinned.errors).toBe(0);
      expect(r.pinned.errorRate).toBe(0);
    }
  });

  it("latest-only arm errs and tracks the exposure ceiling (rises with publish rate)", async () => {
    const results = await runTier2a(params);
    const byRate = Object.fromEntries(results.map((r) => [r.publishRatePerHour, r]));
    // The faithful consumer flips on any drift, so latest-only ≈ exposure.
    for (const r of results) {
      expect(r.latestOnly.errorRate).toBeGreaterThan(0);
      expect(Math.abs(r.latestOnly.errorRate - r.exposure)).toBeLessThan(0.05);
    }
    expect(byRate[20].latestOnly.errorRate).toBeGreaterThan(byRate[1].latestOnly.errorRate);
  });
});
