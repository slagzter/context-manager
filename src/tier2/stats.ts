// Tier 2b — statistics for a paired binary A/B (pinned vs latest-only).
//
// Each trial yields two booleans: did the pinned arm err, did the latest-only arm
// err. The 2×2 count table over N paired trials is:
//
//                      latest CORRECT   latest ERROR
//   pinned CORRECT           a               b
//   pinned ERROR             c               d
//
//   • b = pinned right, latest wrong  → discordant, latest-only worse
//   • c = pinned wrong, latest right  → discordant, pinned worse
//   McNemar tests H0: b == c (the two arms err at the same rate). For the small N a
//   billable run affords, use the EXACT two-sided binomial, not the χ² approximation.
//   The effect size is the paired RISK DIFFERENCE, latestError − pinnedError = (b−c)/N.

const Z95 = 1.959963984540054;

export interface Pair {
  pinnedError: boolean;
  latestError: boolean;
}

/** Exact two-sided McNemar p-value: 2·P(X ≤ min(b,c)), X ~ Binomial(b+c, 0.5). */
export function mcnemarExactP(b: number, c: number): number {
  const n = b + c;
  if (n === 0) return 1;
  const k = Math.min(b, c);
  let pmf = Math.pow(0.5, n); // P(X = 0)
  let cum = pmf;
  for (let i = 1; i <= k; i++) {
    pmf *= (n - i + 1) / i; // C(n,i)/C(n,i-1); the 0.5^n factor is unchanged
    cum += pmf;
  }
  return Math.min(1, 2 * cum);
}

/** Wilson 95% interval for a binomial proportion k/n. */
export function wilson95(k: number, n: number): [number, number] {
  if (n === 0) return [0, 0];
  const p = k / n;
  const denom = 1 + (Z95 * Z95) / n;
  const center = (p + (Z95 * Z95) / (2 * n)) / denom;
  const half = (Z95 * Math.sqrt((p * (1 - p)) / n + (Z95 * Z95) / (4 * n * n))) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

/**
 * Paired risk difference RD = latestError − pinnedError = (b − c)/n, with the
 * standard paired Wald SE = sqrt(b + c − (b−c)²/n) / n.
 */
export function pairedRiskDifference(b: number, c: number, n: number): {
  riskDifference: number;
  se: number;
  ci95: [number, number];
} {
  if (n === 0) return { riskDifference: 0, se: 0, ci95: [0, 0] };
  const rd = (b - c) / n;
  const se = Math.sqrt(Math.max(0, b + c - (b - c) ** 2 / n)) / n;
  return { riskDifference: rd, se, ci95: [Math.max(-1, rd - Z95 * se), Math.min(1, rd + Z95 * se)] };
}

export interface PairedAnalysis {
  n: number;
  table: { a: number; b: number; c: number; d: number };
  pinned: { errors: number; errorRate: number; ci95: [number, number] };
  latestOnly: { errors: number; errorRate: number; ci95: [number, number] };
  discordant: { pinnedRightLatestWrong: number; pinnedWrongLatestRight: number };
  mcnemar: { method: "exact-binomial"; pValue: number };
  riskDifference: number;
  riskDifferenceCi95: [number, number];
  riskDifferenceSe: number;
}

export function analyzePaired(pairs: Pair[]): PairedAnalysis {
  let a = 0;
  let b = 0;
  let c = 0;
  let d = 0;
  for (const p of pairs) {
    if (!p.pinnedError && !p.latestError) a++;
    else if (!p.pinnedError && p.latestError) b++;
    else if (p.pinnedError && !p.latestError) c++;
    else d++;
  }
  const n = pairs.length;
  const pinnedErrors = c + d;
  const latestErrors = b + d;
  const rd = pairedRiskDifference(b, c, n);
  return {
    n,
    table: { a, b, c, d },
    pinned: { errors: pinnedErrors, errorRate: n ? pinnedErrors / n : 0, ci95: wilson95(pinnedErrors, n) },
    latestOnly: { errors: latestErrors, errorRate: n ? latestErrors / n : 0, ci95: wilson95(latestErrors, n) },
    discordant: { pinnedRightLatestWrong: b, pinnedWrongLatestRight: c },
    mcnemar: { method: "exact-binomial", pValue: mcnemarExactP(b, c) },
    riskDifference: rd.riskDifference,
    riskDifferenceCi95: rd.ci95,
    riskDifferenceSe: rd.se,
  };
}
