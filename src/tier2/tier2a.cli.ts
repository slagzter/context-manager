import { mkdirSync, writeFileSync } from "node:fs";
import { runTier2a, DEFAULT_TIER2A_PARAMS, TIER2A_SCENARIO, type Tier2aRateResult } from "./tier2a";

const params = DEFAULT_TIER2A_PARAMS;
const results = await runTier2a(params);

function pct(x: number): string {
  return (x * 100).toFixed(1) + "%";
}

console.log("\nTier 2a — structural error CEILING (no LLM), K=%d trials/arm", params.trials);
console.log("scope=%d artifacts, task=%ds, groundTruth=%s\n", TIER2A_SCENARIO.scope.length, params.taskDurationSec, JSON.stringify(TIER2A_SCENARIO.groundTruth));
console.log("λ/hr   pinned err   latest-only err   Tier1 exposure");
console.log("-----  -----------  ----------------  --------------");
for (const r of results as Tier2aRateResult[]) {
  console.log(
    "%s  %s      %s          %s",
    String(r.publishRatePerHour).padStart(5),
    pct(r.pinned.errorRate).padStart(7),
    pct(r.latestOnly.errorRate).padStart(7),
    pct(r.exposure).padStart(7),
  );
}

const pinnedTotal = results.reduce((n, r) => n + r.pinned.errors, 0);
console.log("\npinned arm total errors across all rates: %d (MUST be 0 — it is a provable ceiling floor)", pinnedTotal);
console.log("latest-only error tracks Tier 1 exposure because this faithful consumer flips on ANY drift.");
console.log("This is a MODEL-CONDITIONAL CEILING (upper bound), not the real error rate (that is Tier 2b).\n");

const out = {
  generatedAt: new Date().toISOString(),
  params,
  scenario: {
    task: TIER2A_SCENARIO.task,
    scope: TIER2A_SCENARIO.scope,
    groundTruth: TIER2A_SCENARIO.groundTruth,
    artifacts: TIER2A_SCENARIO.artifacts,
  },
  results,
};
mkdirSync("results", { recursive: true });
writeFileSync("results/tier2a.json", JSON.stringify(out, null, 2));
console.log("→ wrote results/tier2a.json\n");

if (pinnedTotal !== 0) {
  console.error("FATAL: pinned arm produced an error — the harness is broken, not the model.");
  process.exit(1);
}
