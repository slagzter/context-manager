// Tier 2a — the "faithful consumer" (deterministic, no LLM).
//
// A stand-in for a reasoner that trusts whatever the Context Manager serves and
// combines it directly. It parses one integer out of each in-scope artifact and
// SUMS them. The sum is chosen (via the scenario's v2 > v1 for every artifact) so
// that any version mix — one artifact read at v2 while the task is pinned at v1 —
// strictly changes the total and therefore fails `checkAnswer`. This is what makes
// the consumer *provably* wrong under incoherence: it is the structural bridge from
// "exposed to drift" (Tier 1) to "wrong answer" (Tier 2a), with no model in the loop.

/** Parse the single integer carried by an artifact's content (e.g. "counter = 3"). */
export function parseValue(content: string): number {
  const m = content.match(/-?\d+/);
  if (!m) throw new Error(`faithful consumer: no integer in artifact content ${JSON.stringify(content)}`);
  return parseInt(m[0], 10);
}

/** Combine the parsed values. Sum is order-independent and sensitive to any single change. */
export function combine(values: number[]): number {
  return values.reduce((acc, v) => acc + v, 0);
}

/**
 * The consumer's answer from the retrieved artifact contents (in scope order),
 * as the string the scenario's `checkAnswer` verifies against.
 */
export function faithfulAnswer(contents: string[]): string {
  return String(combine(contents.map(parseValue)));
}
