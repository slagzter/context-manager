// Tier 2b CLI — `npm run tier2b`. Runs K paired A/B trials, computes the McNemar
// test + risk-difference CI, and writes results/tier2b.json.
//
// THIS RUNS A REAL, BILLABLE AGENT unless TIER2B_FAKE=1.
//
// Env knobs:
//   AUTH_MODE       "subscription" (default) | "api-key"   — see auth.ts
//   TIER2B_TRIALS   number of paired trials (default 20)
//   TIER2B_FAKE     "1" → use the deterministic no-API fake agent (pipeline dry-run;
//                          writes an isLiveMeasurement:false results file)
//
// Billing safety: active mode logged at startup; subscription mode ignores
// ANTHROPIC_API_KEY; on a subscription failure the run STOPS and asks — it never
// falls back to api-key billing. Per-arm spend capped by maxBudgetUsd + maxTurns.
// Every request/response is streamed to logs/tier2b/.

import { mkdirSync, createWriteStream, writeFileSync } from "node:fs";
import { resolveAuth, resolveAuthMode, logAuthMode, SubscriptionAuthError } from "./auth";
import { makeClaudeAgent } from "./claudeAgent";
import { fakeReverifyingAgent, type Agent, type Logger } from "./agent";
import { runPairedTrials, buildTier2bReport } from "./tier2b";
import { TIER2B_SCENARIO, TIER2B_SYSTEM_PROMPT } from "./tier2bScenario";

const MODEL = "claude-opus-4-8"; // pinned for determinism
const MAX_TURNS = 8;
const MAX_BUDGET_USD = 1.0; // per-arm spend ceiling
const TRIALS = Math.max(1, Number(process.env.TIER2B_TRIALS ?? 20));
const FAKE = process.env.TIER2B_FAKE === "1";

function createJsonlLogger(filePath: string): Logger & { close: () => void } {
  const stream = createWriteStream(filePath, { flags: "a" });
  return {
    log: (entry) => stream.write(JSON.stringify({ at: new Date().toISOString(), entry }) + "\n"),
    close: () => stream.end(),
  };
}

function pct(x: number): string {
  return (x * 100).toFixed(1) + "%";
}

async function main(): Promise<void> {
  const mode = resolveAuthMode();

  let agent: Agent;
  let isLive: boolean;
  let provenance: string;

  if (FAKE) {
    agent = fakeReverifyingAgent;
    isLive = false;
    provenance = "dry-run — deterministic fake agent (NO LLM). Proves the pipeline; not a measurement.";
    console.log("[tier2b] TIER2B_FAKE=1 — deterministic no-API dry-run (pipeline only, no measurement).");
  } else {
    logAuthMode(mode); // rule #5
    try {
      resolveAuth(); // fail fast on a misconfigured api-key mode
    } catch (e) {
      console.error(`[tier2b] ${(e as Error).message}`);
      process.exit(1);
    }
    agent = makeClaudeAgent({ model: MODEL, systemPrompt: TIER2B_SYSTEM_PROMPT, maxTurns: MAX_TURNS, maxBudgetUsd: MAX_BUDGET_USD });
    isLive = true;
    provenance = `live measurement — ${MODEL} via @anthropic-ai/claude-agent-sdk (AUTH_MODE=${mode})`;
  }

  mkdirSync("logs/tier2b", { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const logPath = `logs/tier2b/run-${stamp}.jsonl`;
  const logger = createJsonlLogger(logPath);

  console.log(`\nTier 2b — paired A/B, K=${TRIALS} (model=${FAKE ? "fake" : MODEL}, groundTruth=${TIER2B_SCENARIO.groundTruth})\n`);

  try {
    const pairs = await runPairedTrials(agent, TIER2B_SCENARIO, TRIALS, { logger });
    const report = buildTier2bReport(pairs, {
      isLiveMeasurement: isLive,
      provenance,
      agent: agent.name,
      model: FAKE ? "fake-reverifying" : MODEL,
      authMode: FAKE ? "none" : mode,
      scenario: { task: TIER2B_SCENARIO.task, scope: TIER2B_SCENARIO.scope, groundTruth: TIER2B_SCENARIO.groundTruth },
    });

    if (report.pinnedInvariantBroken) {
      console.error("[tier2b] FATAL: a pinned trial served v2 — the harness (not the model) is broken.");
      process.exit(3);
    }

    mkdirSync("results", { recursive: true });
    writeFileSync("results/tier2b.json", JSON.stringify(report, null, 2));

    const a = report.arms;
    const p = report.paired;
    console.log(`included pairs: ${report.includedPairs}   excluded (manipulation check): ${report.excludedInvalid}`);
    console.log(`pinned error (ε₀):  ${pct(a.pinned.errorRate)}  95% CI [${pct(a.pinned.ci95[0])}, ${pct(a.pinned.ci95[1])}]`);
    console.log(`latest-only error:  ${pct(a.latestOnly.errorRate)}  95% CI [${pct(a.latestOnly.ci95[0])}, ${pct(a.latestOnly.ci95[1])}]`);
    console.log(`risk difference:    ${pct(p.riskDifference)}  95% CI [${pct(p.riskDifferenceCi95[0])}, ${pct(p.riskDifferenceCi95[1])}]`);
    console.log(`McNemar (exact):    p = ${p.mcnemar.pValue.toExponential(2)}   discordant b=${p.discordant.pinnedRightLatestWrong} c=${p.discordant.pinnedWrongLatestRight}`);
    if (isLive) console.log(`spend: $${report.telemetry.totalUsd.toFixed(4)}   mean latency: ${report.telemetry.meanLatencyMs?.toFixed(0) ?? "—"} ms`);
    console.log(`\n→ wrote results/tier2b.json   (log: ${logPath})`);
    console.log(`⚠ ${report.scopeCaveat}\n`);
  } catch (e) {
    if (mode === "subscription" && isLive) {
      // Rule #6 — STOP and ask; do NOT retry with api-key billing.
      console.error(
        "\n[tier2b] STOP: the subscription run failed and I will not fall back to api-key billing.\n" +
          "         Run `claude login` (or set CLAUDE_CODE_OAUTH_TOKEN), confirm `claude` works, then retry.\n",
      );
      console.error(`         details: ${e instanceof SubscriptionAuthError ? e.message : String(e)}`);
      process.exit(2);
    }
    throw e;
  } finally {
    logger.close();
  }
}

await main();
