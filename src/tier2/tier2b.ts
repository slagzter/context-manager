// Tier 2b — the A/B harness. Runs one trial of an Agent against one serving arm:
//
//   • "pinned"      → ContextManagerCore (frozen manifest) — drift must NOT reach it.
//   • "latest-only" → LatestOnlyContextManager — drift DOES reach a re-read.
//
// Same task, same prompt, same drift schedule — only the serving layer differs.
// Drift is injected by publishing v2 of an artifact right AFTER its first read, so
// a re-read observes it under latest-only while pinning holds the line. The audit
// log (recorded by both serving layers) drives the manipulation check.

import { ContextManagerCore, type Caller } from "../core";
import { LatestOnlyContextManager } from "../naive";
import { InMemoryArtifactStore, HmacViewTokens, InMemoryAuditor } from "../memory";
import { seedScenario, type Scenario } from "./scenario";
import { type Agent, type RetrieveFn, type Logger, nullLogger } from "./agent";
import { analyzePaired, type PairedAnalysis, type Pair } from "./stats";

export type Arm = "pinned" | "latest-only";
export const ARMS: readonly Arm[] = ["pinned", "latest-only"] as const;

export interface TrialResult {
  arm: Arm;
  answer: string;
  correct: boolean;
  /** Distinct artifact versions the agent actually retrieved (from the audit log). */
  versionsSeen: string[];
  /** Manipulation check: did the agent retrieve a v2 during the run? */
  sawV2: boolean;
  /**
   * Whether the trial is interpretable:
   *  • latest-only → valid iff the agent actually observed drift (sawV2). A trial
   *    where it never re-read after v2 landed is uninterpretable — exclude/retry.
   *  • pinned      → valid iff pinning held (never served v2). If it ever saw v2,
   *    the harness (not the model) is broken.
   */
  valid: boolean;
  retrieveCount: number;
  /** Per-trial telemetry from the live agent (undefined for the fake agent). */
  usd?: number;
  durationMs?: number;
  inputTokens?: number;
  outputTokens?: number;
}

const CALLER_SUB = "agent:tier2b";

export interface RunTrialOptions {
  logger?: Logger;
}

export async function runTrial(
  agent: Agent,
  arm: Arm,
  scenario: Scenario,
  opts: RunTrialOptions = {},
): Promise<TrialResult> {
  const logger = opts.logger ?? nullLogger;
  const store = new InMemoryArtifactStore();
  seedScenario(store, scenario); // v1 for every artifact
  const audit = new InMemoryAuditor();
  const caller: Caller = { sub: CALLER_SUB, scopes: [...scenario.scope] };

  // Publish v2 the first time an artifact is read, so a re-read drifts (latest-only)
  // while the pinned manifest is unaffected. Same schedule for both arms.
  const drifted = new Set<string>();
  const injectDriftAfterFirstRead = (ref: string): void => {
    if (drifted.has(ref)) return;
    drifted.add(ref);
    const spec = scenario.artifacts.find((a) => a.id === ref);
    if (spec) store.publish(ref, "v2", spec.v2);
  };

  let retrieve: RetrieveFn;
  if (arm === "pinned") {
    const core = new ContextManagerCore(store, new HmacViewTokens("tier2b"), audit);
    const { viewToken } = await core.openSession(caller, scenario.task, scenario.scope);
    retrieve = async (ref) => {
      const res = await core.retrieve(caller, viewToken, ref);
      injectDriftAfterFirstRead(ref);
      return res.content;
    };
  } else {
    const naive = new LatestOnlyContextManager(store, audit);
    const session = await naive.openSession(caller, scenario.task, scenario.scope);
    retrieve = async (ref) => {
      const res = await naive.retrieve(caller, session.sessionId, ref);
      injectDriftAfterFirstRead(ref);
      return res.content;
    };
  }

  const res = await agent.run({ task: scenario.task, scope: scenario.scope, retrieve, logger });

  const retrieves = audit.log.filter((e) => e.action === "retrieve");
  const versionsSeen = [...new Set(retrieves.map((e) => e.version).filter((v): v is string => !!v))];
  const sawV2 = versionsSeen.includes("v2");
  const correct = scenario.checkAnswer(res.answer);
  const valid = arm === "latest-only" ? sawV2 : !sawV2;

  return {
    arm,
    answer: res.answer,
    correct,
    versionsSeen,
    sawV2,
    valid,
    retrieveCount: retrieves.length,
    usd: res.usd,
    durationMs: res.durationMs,
    inputTokens: res.inputTokens,
    outputTokens: res.outputTokens,
  };
}

// ── Paired A/B over K trials ─────────────────────────────────────────────────

export interface PairedTrial {
  index: number;
  pinned: TrialResult;
  latest: TrialResult;
}

/**
 * Run K paired trials — both arms per trial, same scenario/prompt/drift schedule
 * (a paired design). With a live LLM, cross-trial variance is the model's own
 * stochasticity; with the fake agent every trial is identical.
 */
export async function runPairedTrials(
  agent: Agent,
  scenario: Scenario,
  k: number,
  opts: RunTrialOptions = {},
): Promise<PairedTrial[]> {
  const out: PairedTrial[] = [];
  for (let i = 0; i < k; i++) {
    const pinned = await runTrial(agent, "pinned", scenario, opts);
    const latest = await runTrial(agent, "latest-only", scenario, opts);
    out.push({ index: i, pinned, latest });
  }
  return out;
}

// ── Analysis & report ────────────────────────────────────────────────────────

export interface Tier2bAnalysis extends PairedAnalysis {
  /** Latest-only trials excluded because the agent never observed drift (manipulation check). */
  excludedInvalid: number;
  /** True if any pinned trial served a v2 — a harness bug, not a model effect. */
  pinnedInvariantBroken: boolean;
  telemetry: { totalUsd: number; meanLatencyMs: number | null; totalInputTokens: number; totalOutputTokens: number };
}

/**
 * Reduce paired trials to the headline statistics. ⚠ Excludes latest-only trials
 * that failed the manipulation check (the paired pinned trial drops with them), so
 * every number is over interpretable pairs only. The pinned arm's ε₀ is reported
 * alongside the delta — the story is the *difference*, not the absolute latest rate.
 */
export function analyzeTier2b(pairs: PairedTrial[]): Tier2bAnalysis {
  const valid = pairs.filter((p) => p.latest.valid);
  const excludedInvalid = pairs.length - valid.length;
  const pinnedInvariantBroken = pairs.some((p) => !p.pinned.valid);

  const binary: Pair[] = valid.map((p) => ({ pinnedError: !p.pinned.correct, latestError: !p.latest.correct }));
  const analysis = analyzePaired(binary);

  const withUsd = valid.flatMap((p) => [p.pinned, p.latest]);
  const totalUsd = withUsd.reduce((s, t) => s + (t.usd ?? 0), 0);
  const latencies = withUsd.map((t) => t.durationMs).filter((x): x is number => typeof x === "number");
  const meanLatencyMs = latencies.length ? latencies.reduce((s, x) => s + x, 0) / latencies.length : null;
  const totalInputTokens = withUsd.reduce((s, t) => s + (t.inputTokens ?? 0), 0);
  const totalOutputTokens = withUsd.reduce((s, t) => s + (t.outputTokens ?? 0), 0);

  return {
    ...analysis,
    excludedInvalid,
    pinnedInvariantBroken,
    telemetry: { totalUsd, meanLatencyMs, totalInputTokens, totalOutputTokens },
  };
}

/** Tier 1 closed-form exposure 1 − e^(−Λ), Λ = S·(λ/3600)·T. */
function exposure(scopeSize: number, ratePerHour: number, taskDurationSec: number): number {
  return 1 - Math.exp(-scopeSize * (ratePerHour / 3600) * taskDurationSec);
}

export interface SensitivityRow {
  publishRatePerHour: number;
  exposure: number;
  pErrorGivenIncoherent: number;
  projectedFleetError: number;
}

/**
 * WHAT-IF projection (not a measurement): combine this task's measured
 * P(error | incoherent) with the Tier 1 exposure model for a 5-artifact / 120 s
 * fleet task, across publish rates. Projected error ≈ exposure(rate) × P(error|incoherent).
 */
export function sensitivityGrid(
  pErrorGivenIncoherent: number,
  rates: number[] = [1, 5, 10, 20],
  scopeSize = 5,
  taskDurationSec = 120,
): SensitivityRow[] {
  return rates.map((r) => {
    const e = exposure(scopeSize, r, taskDurationSec);
    return { publishRatePerHour: r, exposure: e, pErrorGivenIncoherent, projectedFleetError: e * pErrorGivenIncoherent };
  });
}

export const SCOPE_CAVEAT =
  "These numbers are specific to THIS task and this model, not a universal drift error rate. " +
  "The headline is the risk difference (latest-only − pinned), and it is scoped to the scenario " +
  "in tier2bScenario.ts. The sensitivity grid is a what-if projection, not a measurement.";

export interface Tier2bReportMeta {
  isLiveMeasurement: boolean;
  provenance: string;
  agent: string;
  model: string;
  authMode: string;
  scenario: { task: string; scope: string[]; groundTruth: string };
}

/** Assemble the full results/tier2b.json payload (pure — no fs). */
export function buildTier2bReport(pairs: PairedTrial[], meta: Tier2bReportMeta) {
  const analysis = analyzeTier2b(pairs);
  return {
    ...meta,
    generatedAt: new Date().toISOString(),
    trials: pairs.length,
    includedPairs: analysis.n,
    excludedInvalid: analysis.excludedInvalid,
    pinnedInvariantBroken: analysis.pinnedInvariantBroken,
    arms: {
      pinned: { errors: analysis.pinned.errors, n: analysis.n, errorRate: analysis.pinned.errorRate, ci95: analysis.pinned.ci95 },
      latestOnly: { errors: analysis.latestOnly.errors, n: analysis.n, errorRate: analysis.latestOnly.errorRate, ci95: analysis.latestOnly.ci95 },
    },
    paired: {
      table: analysis.table,
      discordant: analysis.discordant,
      mcnemar: analysis.mcnemar,
      riskDifference: analysis.riskDifference,
      riskDifferenceCi95: analysis.riskDifferenceCi95,
      riskDifferenceSe: analysis.riskDifferenceSe,
    },
    telemetry: analysis.telemetry,
    sensitivity: sensitivityGrid(analysis.latestOnly.errorRate),
    scopeCaveat: SCOPE_CAVEAT,
  };
}
