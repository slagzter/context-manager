import { mkdirSync, writeFileSync } from "node:fs";
import { runBench, type BenchResult } from "./overhead";

const results = await runBench();

const by = (op: string) => results.find((r) => r.op.startsWith(op))!;
const pinned = by("retrieve (pinned)");
const latest = by("retrieve (latest");
const open = by("open_context");

const deltaNs = pinned.nsPerOp - latest.nsPerOp;
const deltaPct = (deltaNs / latest.nsPerOp) * 100;

console.log("\nTier 3 — pinning overhead (real core, node:crypto), iters=%d\n", pinned.iterations);
console.log("op                                 ns/op        ops/sec");
console.log("---------------------------------  -----------  -------------");
for (const r of results as BenchResult[]) {
  console.log("%s  %s  %s", r.op.padEnd(33), r.nsPerOp.toFixed(1).padStart(11), Math.round(r.opsPerSec).toLocaleString().padStart(13));
}
console.log("\nper-retrieve overhead: %s ns (%s%%) vs latest-only", deltaNs.toFixed(1), deltaPct.toFixed(1));
console.log("session open cost (amortized over a task): %s ns, once", open.nsPerOp.toFixed(0));
console.log("\ncontext: a single LLM/network round-trip is ~1e6–1e9 ns (ms–s),");
console.log("so the pinning overhead is ~%s of one network hop.\n", ((deltaNs / 1e6) * 100).toFixed(4) + "% of a 1ms hop");

const out = {
  generatedAt: new Date().toISOString(),
  iterations: pinned.iterations,
  perRetrieveOverheadNs: deltaNs,
  perRetrieveOverheadPct: deltaPct,
  sessionOpenNs: open.nsPerOp,
  results,
};
mkdirSync("results", { recursive: true });
writeFileSync("results/overhead.json", JSON.stringify(out, null, 2));
console.log("→ wrote results/overhead.json\n");
