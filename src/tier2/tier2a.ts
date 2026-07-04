// Tier 2a — structural error ceiling (no LLM), measured on the REAL serving layers.
//
// For each trial we build a fresh store seeded at v1, open a task, let the scheduled
// drift land during the task window, then have the faithful consumer read every
// in-scope artifact and combine it:
//
//   • pinned arm      → ContextManagerCore.retrieve resolves the FROZEN manifest,
//                       so every read is v1 → answer == groundTruth → error 0 (always).
//   • latest-only arm → LatestOnlyContextManager.retrieve resolves LATEST, so any
//                       artifact whose v2 landed reads v2 → the sum changes → error.
//
// Because the consumer combines at task end (all in-window drift has landed) and the
// scenario picks v2 > v1 for every artifact, ANY nonempty drift flips the answer:
// P(incoherence flips) = 1, so the latest-only error tracks the Tier 1 exposure
// curve. This is a MODEL-CONDITIONAL CEILING ("if the consumer is faithful …"), an
// upper bound on error, not the real rate — that is Tier 2b.

import { ContextManagerCore, type Caller } from "../core";
import { LatestOnlyContextManager } from "../naive";
import { InMemoryArtifactStore, HmacViewTokens, InMemoryAuditor } from "../memory";
import { DEFAULT_RATES } from "../sim/incidence";
import { type Scenario, seedScenario, publishDrift, generateDriftSchedule } from "./scenario";
import { faithfulAnswer } from "./faithfulConsumer";

// ── Canonical Tier 2a scenario ───────────────────────────────────────────────
// Five artifacts to mirror the Tier 1 headline scope (scope = 5, task = 120 s).
// v1 sums to 15 = groundTruth; every v2 = v1 + 10 (strictly larger), so any subset
// drifting to v2 raises the sum above 15 and fails the check.
const V1 = [1, 2, 3, 4, 5];
export const TIER2A_SCENARIO: Scenario = {
  artifacts: V1.map((v, i) => ({ id: `counter:${i}`, v1: `counter = ${v}`, v2: `counter = ${v + 10}` })),
  scope: V1.map((_, i) => `counter:${i}`),
  task: "Sum the five counters (each read at the same, pinned version).",
  checkAnswer: (output) => output.trim() === "15",
  groundTruth: "15",
};

const CALLER: Caller = { sub: "agent:tier2a", scopes: [...TIER2A_SCENARIO.scope] };

export interface Tier2aParams {
  taskDurationSec: number;
  trials: number;
  seed: number;
  rates: number[];
}

export const DEFAULT_TIER2A_PARAMS: Tier2aParams = {
  taskDurationSec: 120,
  trials: 20_000,
  seed: 42,
  rates: DEFAULT_RATES,
};

export interface ArmResult {
  errors: number;
  trials: number;
  errorRate: number;
}

export interface Tier2aRateResult {
  publishRatePerHour: number;
  pinned: ArmResult;
  latestOnly: ArmResult;
  /** Tier 1 closed-form exposure 1 − e^(−Λ), for side-by-side comparison. */
  exposure: number;
}

/** One pinned-arm trial. Returns 1 if the answer is wrong (should never happen), else 0. */
async function pinnedTrial(scenario: Scenario, driftSeed: number, taskDurationSec: number, rate: number): Promise<number> {
  const store = new InMemoryArtifactStore();
  seedScenario(store, scenario);
  const core = new ContextManagerCore(store, new HmacViewTokens("tier2a"), new InMemoryAuditor());

  const { viewToken } = await core.openSession(CALLER, scenario.task, scenario.scope);
  // Drift lands DURING the task; pinning must hold the consumer to v1 regardless.
  for (const ev of generateDriftSchedule({ scope: scenario.scope, taskDurationSec, publishRatePerHour: rate, seed: driftSeed })) {
    publishDrift(store, scenario, ev);
  }
  const contents: string[] = [];
  for (const id of scenario.scope) contents.push((await core.retrieve(CALLER, viewToken, id)).content);

  return scenario.checkAnswer(faithfulAnswer(contents)) ? 0 : 1;
}

/** One latest-only trial. Returns 1 if the answer is wrong (whenever any drift landed). */
async function latestOnlyTrial(scenario: Scenario, driftSeed: number, taskDurationSec: number, rate: number): Promise<number> {
  const store = new InMemoryArtifactStore();
  seedScenario(store, scenario);
  const naive = new LatestOnlyContextManager(store, new InMemoryAuditor());

  const session = await naive.openSession(CALLER, scenario.task, scenario.scope);
  for (const ev of generateDriftSchedule({ scope: scenario.scope, taskDurationSec, publishRatePerHour: rate, seed: driftSeed })) {
    publishDrift(store, scenario, ev);
  }
  const contents: string[] = [];
  for (const id of scenario.scope) contents.push((await naive.retrieve(CALLER, session.sessionId, id)).content);

  return scenario.checkAnswer(faithfulAnswer(contents)) ? 0 : 1;
}

function exposure(scopeSize: number, rate: number, taskDurationSec: number): number {
  const lambdaTotal = scopeSize * (rate / 3600) * taskDurationSec;
  return 1 - Math.exp(-lambdaTotal);
}

/** Run the whole publish-rate sweep for both arms. */
export async function runTier2a(
  params: Tier2aParams = DEFAULT_TIER2A_PARAMS,
  scenario: Scenario = TIER2A_SCENARIO,
): Promise<Tier2aRateResult[]> {
  const { taskDurationSec, trials, seed, rates } = params;
  const out: Tier2aRateResult[] = [];

  for (let r = 0; r < rates.length; r++) {
    const rate = rates[r];
    let pinnedErrors = 0;
    let latestErrors = 0;
    for (let t = 0; t < trials; t++) {
      // Distinct, reproducible drift seed per (rate, trial). Both arms share it so
      // they see the identical drift schedule — a paired comparison.
      const driftSeed = seed + r * trials + t;
      pinnedErrors += await pinnedTrial(scenario, driftSeed, taskDurationSec, rate);
      latestErrors += await latestOnlyTrial(scenario, driftSeed, taskDurationSec, rate);
    }
    out.push({
      publishRatePerHour: rate,
      pinned: { errors: pinnedErrors, trials, errorRate: pinnedErrors / trials },
      latestOnly: { errors: latestErrors, trials, errorRate: latestErrors / trials },
      exposure: exposure(scenario.scope.length, rate, taskDurationSec),
    });
  }
  return out;
}
