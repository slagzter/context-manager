// Tier 1 — drift *exposure* incidence (Monte Carlo + analytical check).
//
// Metric: probability that at least one in-scope artifact is republished during
// a task window. This measures EXPOSURE (how often a task is at risk), not the
// error rate itself (that is Tier 2). Pure functions — no Node/browser deps —
// so the same code runs in the CLI and in the React app.

export interface IncidenceParams {
  scopeSize: number; // S artifacts pinned for the task
  taskDurationSec: number; // T — how long the task runs
  publishRatePerHour: number; // λ — republishes per artifact per hour
  trials: number; // K Monte Carlo trials
  seed?: number;
}

export interface IncidenceResult {
  publishRatePerHour: number;
  pHat: number; // empirical P(≥1 republish during the task)
  ci95: [number, number]; // Wilson 95% interval
  analytical: number; // closed form: 1 − e^(−Λ)
  lambdaTotal: number; // Λ = S · (λ/3600) · T
}

// Deterministic RNG (mulberry32) for reproducible runs.
// Exported so the Tier 2 drift schedule (src/tier2/scenario.ts) draws from the
// exact same stream, keeping its drift model identical to these exposure numbers.
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Poisson sampler (Knuth) — fine for the small/medium means in this model.
function samplePoisson(rng: () => number, mean: number): number {
  if (mean <= 0) return 0;
  const L = Math.exp(-mean);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rng();
  } while (p > L);
  return k - 1;
}

function wilson95(k: number, n: number): [number, number] {
  if (n === 0) return [0, 0];
  const z = 1.959963984540054;
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

export function estimateIncidence(params: IncidenceParams): IncidenceResult {
  const { scopeSize, taskDurationSec, publishRatePerHour, trials, seed = 42 } = params;
  const lambdaTotal = scopeSize * (publishRatePerHour / 3600) * taskDurationSec;
  const rng = mulberry32(seed);

  let drifted = 0;
  for (let i = 0; i < trials; i++) {
    // Total republish events across the scope during the window.
    if (samplePoisson(rng, lambdaTotal) >= 1) drifted++;
  }

  const pHat = drifted / trials;
  return {
    publishRatePerHour,
    pHat,
    ci95: wilson95(drifted, trials),
    analytical: 1 - Math.exp(-lambdaTotal),
    lambdaTotal,
  };
}

/** Sweep publish rate to produce the exposure curve shown in the UI/post. */
export function sweepPublishRate(
  base: Omit<IncidenceParams, "publishRatePerHour">,
  rates: number[],
): IncidenceResult[] {
  return rates.map((publishRatePerHour, idx) =>
    estimateIncidence({ ...base, publishRatePerHour, seed: (base.seed ?? 42) + idx }),
  );
}

export const DEFAULT_RATES = [0.5, 1, 2, 5, 10, 20];
