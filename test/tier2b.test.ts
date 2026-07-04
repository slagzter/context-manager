import { describe, it, expect } from "vitest";
import { resolveAuthMode, resolveAuth } from "../src/tier2/auth";
import { TIER2B_SCENARIO } from "../src/tier2/tier2bScenario";
import { fakeReverifyingAgent } from "../src/tier2/agent";
import { runTrial, runPairedTrials, analyzeTier2b, buildTier2bReport } from "../src/tier2/tier2b";
import { mcnemarExactP, pairedRiskDifference, analyzePaired, type Pair } from "../src/tier2/stats";
import type { Agent } from "../src/tier2/agent";

// ── Auth policy (rules 1, 5, 6) — no API calls ──────────────────────────────
describe("Tier 2b auth policy", () => {
  it("defaults to subscription when AUTH_MODE is unset or empty", () => {
    expect(resolveAuthMode({})).toBe("subscription");
    expect(resolveAuthMode({ AUTH_MODE: "" })).toBe("subscription");
    expect(resolveAuthMode({ AUTH_MODE: "  Subscription " })).toBe("subscription");
  });

  it("honours an explicit api-key mode and rejects anything else", () => {
    expect(resolveAuthMode({ AUTH_MODE: "api-key" })).toBe("api-key");
    expect(() => resolveAuthMode({ AUTH_MODE: "apikey" })).toThrow(/invalid AUTH_MODE/);
  });

  it("IGNORES ANTHROPIC_API_KEY in subscription mode (rule #5)", () => {
    const { mode, env } = resolveAuth({ AUTH_MODE: "subscription", ANTHROPIC_API_KEY: "sk-should-be-ignored", ANTHROPIC_AUTH_TOKEN: "tok" });
    expect(mode).toBe("subscription");
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });

  it("keeps subscription tokens intact in subscription mode", () => {
    const { env } = resolveAuth({ ANTHROPIC_API_KEY: "sk-x", CLAUDE_CODE_OAUTH_TOKEN: "oauth-tok" });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe("oauth-tok");
  });

  it("requires ANTHROPIC_API_KEY when api-key mode is explicitly selected", () => {
    expect(() => resolveAuth({ AUTH_MODE: "api-key" })).toThrow(/ANTHROPIC_API_KEY is not set/);
    const { mode, env } = resolveAuth({ AUTH_MODE: "api-key", ANTHROPIC_API_KEY: "sk-real" });
    expect(mode).toBe("api-key");
    expect(env.ANTHROPIC_API_KEY).toBe("sk-real");
  });
});

// ── Scenario coherence property (⚠) ─────────────────────────────────────────
describe("Tier 2b scenario", () => {
  const s = TIER2B_SCENARIO;
  it("passes only the coherent v1 answer (36)", () => {
    expect(s.checkAnswer("ANSWER: 36")).toBe(true);
    expect(s.checkAnswer("some reasoning\nANSWER: 36")).toBe(true);
  });
  it("fails every version mix and the fully-drifted answer", () => {
    for (const wrong of ["60", "84", "140"]) expect(s.checkAnswer(`ANSWER: ${wrong}`)).toBe(false);
  });
  it("requires the ANSWER marker", () => {
    expect(s.checkAnswer("the total is 36")).toBe(false);
  });
});

// ── Harness + manipulation check via the fake agent (no API) ────────────────
describe("Tier 2b harness (fake re-verifying agent)", () => {
  it("pinned arm: correct, never sees v2, pinning holds", async () => {
    const r = await runTrial(fakeReverifyingAgent, "pinned", TIER2B_SCENARIO);
    expect(r.correct).toBe(true); // 3 × 12 = 36
    expect(r.sawV2).toBe(false);
    expect(r.valid).toBe(true);
    expect(r.versionsSeen).toEqual(["v1"]);
  });

  it("latest-only arm: wrong under drift, manipulation check passes (saw v2)", async () => {
    const r = await runTrial(fakeReverifyingAgent, "latest-only", TIER2B_SCENARIO);
    expect(r.correct).toBe(false); // 7 × 20 = 140 ≠ 36
    expect(r.sawV2).toBe(true);
    expect(r.valid).toBe(true);
    expect(r.versionsSeen).toContain("v2");
  });

  it("flags a latest-only trial INVALID when the agent never re-reads (never sees v2)", async () => {
    // A read-once agent never observes drift → uninterpretable trial.
    const readOnceAgent: Agent = {
      name: "read-once",
      async run({ scope, retrieve }) {
        let product = 1;
        for (const id of scope) product *= parseInt((await retrieve(id)).match(/\d+/)![0], 10);
        return { answer: `ANSWER: ${product}` };
      },
    };
    const r = await runTrial(readOnceAgent, "latest-only", TIER2B_SCENARIO);
    expect(r.sawV2).toBe(false);
    expect(r.valid).toBe(false); // must be excluded/retried
  });
});

// ── Statistics (pure, no API) ───────────────────────────────────────────────
describe("Tier 2b statistics", () => {
  it("McNemar exact: symmetric discordance is not significant (p=1)", () => {
    expect(mcnemarExactP(5, 5)).toBe(1);
    expect(mcnemarExactP(0, 0)).toBe(1);
  });

  it("McNemar exact: all-one-direction discordance is highly significant", () => {
    expect(mcnemarExactP(20, 0)).toBeCloseTo(2 * Math.pow(0.5, 20), 12);
    expect(mcnemarExactP(20, 0)).toBeLessThan(0.001);
  });

  it("McNemar exact matches the hand-computed value for b=8,c=2", () => {
    // n=10, k=2: 2·(C(10,0)+C(10,1)+C(10,2))·0.5^10 = 2·56/1024
    expect(mcnemarExactP(8, 2)).toBeCloseTo((2 * 56) / 1024, 12);
  });

  it("paired risk difference: all latest-worse → RD=1 with zero-width CI", () => {
    const rd = pairedRiskDifference(30, 0, 30); // b=30, c=0, n=30
    expect(rd.riskDifference).toBe(1);
    expect(rd.se).toBe(0);
    expect(rd.ci95).toEqual([1, 1]);
  });

  it("paired risk difference: balanced discordance → RD≈0", () => {
    const rd = pairedRiskDifference(5, 5, 20);
    expect(rd.riskDifference).toBe(0);
    expect(rd.ci95[0]).toBeLessThan(0);
    expect(rd.ci95[1]).toBeGreaterThan(0);
  });

  it("analyzePaired builds the 2×2 table and both directions of discordance", () => {
    const pairs: Pair[] = [
      { pinnedError: false, latestError: true }, // b
      { pinnedError: false, latestError: true }, // b
      { pinnedError: true, latestError: false }, // c
      { pinnedError: false, latestError: false }, // a
    ];
    const r = analyzePaired(pairs);
    expect(r.table).toEqual({ a: 1, b: 2, c: 1, d: 0 });
    expect(r.pinned.errors).toBe(1); // c+d
    expect(r.latestOnly.errors).toBe(2); // b+d
    expect(r.riskDifference).toBeCloseTo((2 - 1) / 4, 12);
  });
});

// ── Paired runner + report (fake agent, no API) ─────────────────────────────
describe("Tier 2b paired runner (fake agent)", () => {
  it("K paired trials → pinned ε₀=0, latest=100%, RD=1, tiny McNemar p, nothing excluded", async () => {
    const pairs = await runPairedTrials(fakeReverifyingAgent, TIER2B_SCENARIO, 12);
    const a = analyzeTier2b(pairs);
    expect(a.pinnedInvariantBroken).toBe(false);
    expect(a.excludedInvalid).toBe(0);
    expect(a.pinned.errorRate).toBe(0);
    expect(a.latestOnly.errorRate).toBe(1);
    expect(a.riskDifference).toBe(1);
    expect(a.mcnemar.pValue).toBeLessThan(0.001);
    expect(a.discordant).toEqual({ pinnedRightLatestWrong: 12, pinnedWrongLatestRight: 0 });
  });

  it("buildTier2bReport emits the full schema with metadata, sensitivity, and scope caveat", async () => {
    const pairs = await runPairedTrials(fakeReverifyingAgent, TIER2B_SCENARIO, 5);
    const report = buildTier2bReport(pairs, {
      isLiveMeasurement: false,
      provenance: "test",
      agent: "fake-reverifying",
      model: "fake",
      authMode: "none",
      scenario: { task: TIER2B_SCENARIO.task, scope: TIER2B_SCENARIO.scope, groundTruth: TIER2B_SCENARIO.groundTruth },
    });
    expect(report.isLiveMeasurement).toBe(false);
    expect(report.trials).toBe(5);
    expect(report.arms.pinned.errorRate).toBe(0);
    expect(report.paired.mcnemar.method).toBe("exact-binomial");
    expect(report.paired.riskDifferenceCi95).toHaveLength(2);
    expect(report.sensitivity.length).toBeGreaterThan(0);
    expect(report.scopeCaveat).toMatch(/specific to THIS task/i);
  });

  it("excludes latest-only trials that fail the manipulation check", async () => {
    // Read-once agent never re-reads → never sees v2 → every latest pair invalid.
    const readOnce: Agent = {
      name: "read-once",
      async run({ scope, retrieve }) {
        let product = 1;
        for (const id of scope) product *= parseInt((await retrieve(id)).match(/\d+/)![0], 10);
        return { answer: `ANSWER: ${product}` };
      },
    };
    const pairs = await runPairedTrials(readOnce, TIER2B_SCENARIO, 4);
    const a = analyzeTier2b(pairs);
    expect(a.excludedInvalid).toBe(4);
    expect(a.n).toBe(0); // no interpretable pairs remain
  });
});
