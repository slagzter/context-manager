import { mkdirSync, writeFileSync } from "node:fs";
import { sweepPublishRate, DEFAULT_RATES, type IncidenceResult } from "./incidence";

// Headline scenario: a 5-artifact scope, a 2-minute agent task.
const base = { scopeSize: 5, taskDurationSec: 120, trials: 200_000, seed: 42 };

const results = sweepPublishRate(base, DEFAULT_RATES);

function pct(x: number): string {
  return (x * 100).toFixed(1) + "%";
}

console.log("\nTier 1 — drift EXPOSURE incidence (Monte Carlo, K=%d)", base.trials);
console.log("scope=%d artifacts, task=%ds\n", base.scopeSize, base.taskDurationSec);
console.log("λ/hr   Λ      P(≥1 drift)  95% CI                 analytical");
console.log("-----  -----  -----------  ---------------------  ----------");
for (const r of results) {
  console.log(
    "%s  %s  %s      [%s, %s]     %s",
    String(r.publishRatePerHour).padStart(5),
    r.lambdaTotal.toFixed(3).padStart(5),
    pct(r.pHat).padStart(7),
    pct(r.ci95[0]),
    pct(r.ci95[1]),
    pct(r.analytical),
  );
}

const out = { scenario: base, generatedAt: new Date().toISOString(), results };
mkdirSync("results", { recursive: true });
writeFileSync("results/incidence.json", JSON.stringify(out, null, 2));
console.log("\n→ wrote results/incidence.json\n");

// Small self-check: MC must track the closed form.
const maxErr = Math.max(...results.map((r: IncidenceResult) => Math.abs(r.pHat - r.analytical)));
console.log("max |MC − analytical| = %s (sanity: should be < 1%%)\n", pct(maxErr));
