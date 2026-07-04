import { describe, it, expect } from "vitest";
import { estimateIncidence, sweepPublishRate, DEFAULT_RATES } from "../src/sim/incidence";

describe("Tier 1 incidence simulation", () => {
  it("Monte Carlo tracks the closed form within 1%", () => {
    const r = estimateIncidence({ scopeSize: 5, taskDurationSec: 120, publishRatePerHour: 10, trials: 200_000, seed: 7 });
    expect(Math.abs(r.pHat - r.analytical)).toBeLessThan(0.01);
    expect(r.pHat).toBeGreaterThan(r.ci95[0]);
    expect(r.pHat).toBeLessThan(r.ci95[1]);
  });

  it("exposure increases monotonically with publish rate", () => {
    const pts = sweepPublishRate({ scopeSize: 5, taskDurationSec: 120, trials: 50_000, seed: 1 }, DEFAULT_RATES);
    for (let i = 1; i < pts.length; i++) {
      expect(pts[i].analytical).toBeGreaterThan(pts[i - 1].analytical);
    }
  });

  it("zero publish rate means zero exposure", () => {
    const r = estimateIncidence({ scopeSize: 5, taskDurationSec: 120, publishRatePerHour: 0, trials: 10_000, seed: 3 });
    expect(r.pHat).toBe(0);
    expect(r.analytical).toBe(0);
  });
});
