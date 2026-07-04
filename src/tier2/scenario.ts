// Tier 2 — shared scenario abstraction (Wave 0 harness foundation).
//
// A `Scenario` is the single building block that Tier 2a (structural ceiling, no
// LLM) and Tier 2b (real Agent-SDK error rate) both consume: a set of artifacts
// each with a v1 and a v2, the task, an exact ground-truth checker, and — via
// `generateDriftSchedule` — *when* each artifact's v2 lands during the task window.
//
// The drift timing reuses the Tier 1 model: each artifact republishes as a
// homogeneous Poisson process of rate λ/hour, driven by the same deterministic
// mulberry32 RNG as src/sim/incidence.ts. The time of the first republish is the
// Poisson process's first arrival, so the schedule shares the exact drift model
// that produces the Tier 1 exposure numbers: P(v2 within T) = 1 − e^(−(λ/3600)·T).
//
// No new storage: a scenario seeds the existing InMemoryArtifactStore at v1, and a
// drift event publishes v2 on the same store.

import type { InMemoryArtifactStore } from "../memory";
import { mulberry32 } from "../sim/incidence";

export interface ArtifactSpec {
  id: string;
  v1: string;
  v2: string;
}

/** A frozen experimental scenario shared by Tier 2a and Tier 2b. */
export interface Scenario {
  artifacts: ArtifactSpec[];
  /** Artifact ids pinned for the task (usually every artifact's id). */
  scope: string[];
  /** The task prompt / description handed to the consumer or the agent. */
  task: string;
  /**
   * Exact, deterministic verdict on an answer. MUST be regex / numeric equality /
   * set membership — never an LLM judge, which would re-introduce the very variance
   * Tier 2 exists to measure.
   */
  checkAnswer(output: string): boolean;
  /** The one correct answer, derivable only from a coherent (single-version) cut. */
  groundTruth: string;
}

/** A single v1→v2 republish landing at `atSec` into the task window. */
export interface DriftEvent {
  id: string;
  atSec: number;
}

export interface DriftScheduleParams {
  scope: string[];
  taskDurationSec: number;
  /** λ — republishes per artifact per hour (the Tier 1 knob). */
  publishRatePerHour: number;
  seed?: number;
}

/** Publish v1 of every artifact into the store (the pre-task state). */
export function seedScenario(store: InMemoryArtifactStore, scenario: Scenario): void {
  for (const a of scenario.artifacts) store.publish(a.id, "v1", a.v1);
}

/** Publish the v2 of the artifact named by a drift event (the mid-task republish). */
export function publishDrift(store: InMemoryArtifactStore, scenario: Scenario, event: DriftEvent): void {
  const spec = scenario.artifacts.find((a) => a.id === event.id);
  if (!spec) throw new Error(`drift event for unknown artifact '${event.id}'`);
  store.publish(spec.id, "v2", spec.v2);
}

/**
 * Decide WHEN each in-scope artifact's v2 lands within [0, taskDurationSec], using
 * the Tier 1 Poisson model (the first arrival of a rate-λ process). Artifacts whose
 * first republish falls after the window do not drift. Returns events sorted by time
 * so a runner can apply them in order as the task clock advances.
 *
 * Consumes exactly one RNG draw per in-scope artifact, so a fixed seed is fully
 * reproducible.
 */
export function generateDriftSchedule(params: DriftScheduleParams): DriftEvent[] {
  const { scope, taskDurationSec, publishRatePerHour, seed = 42 } = params;
  const rng = mulberry32(seed);
  const ratePerSec = publishRatePerHour / 3600;
  const events: DriftEvent[] = [];
  for (const id of scope) {
    if (ratePerSec <= 0) continue; // no republishes → no drift
    // Time to first republish ~ Exponential(ratePerSec): the arrival time of the
    // same Poisson process Tier 1 counts. P(atSec ≤ T) = 1 − e^(−ratePerSec·T).
    const atSec = -Math.log(1 - rng()) / ratePerSec;
    if (atSec <= taskDurationSec) events.push({ id, atSec });
  }
  return events.sort((a, b) => a.atSec - b.atSec);
}
