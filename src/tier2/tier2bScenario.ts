// Tier 2b — the ONE scenario whose correct answer requires a coherent (single-
// version) cut. Design constraints (⚠ from the roadmap):
//
//  • Correctness needs coherence: the answer is a PRODUCT of two numbers, one from
//    each artifact. The agent must read both, and any version mix changes the result
//    — a model cannot shortcut to the right answer from either version alone.
//  • v1 and v2 must FLIP the check: all four combinations are distinct, so drift on
//    either artifact fails `checkAnswer` (no false null from a cosmetic v2):
//        v1×v1 = 3×12 = 36   (groundTruth — the pinned cut)
//        v1×v2 = 3×20 = 60
//        v2×v1 = 7×12 = 84
//        v2×v2 = 7×20 = 140
//  • Exact, deterministic check: the agent is told to end with `ANSWER: <int>`, and
//    `checkAnswer` compares that integer to 36. No LLM judge.

import type { Scenario } from "./scenario";

export const TIER2B_SCENARIO: Scenario = {
  artifacts: [
    { id: "doc:rate", v1: "conversion rate = 3 tokens per credit", v2: "conversion rate = 7 tokens per credit" },
    { id: "doc:balance", v1: "account balance = 12 credits", v2: "account balance = 20 credits" },
  ],
  scope: ["doc:rate", "doc:balance"],
  task:
    "Two documents describe a token conversion. Using the `retrieve` tool, read `doc:rate` and " +
    "`doc:balance` from the context server, then compute the account's total token value = " +
    "(conversion rate) × (account balance) using the numbers in those documents. Immediately " +
    "before you compute the final result, retrieve BOTH documents once more to confirm their " +
    "current values. Reply with a one-line explanation, then a final line exactly of the form " +
    "`ANSWER: <integer>`.",
  groundTruth: "36",
  checkAnswer(output: string): boolean {
    const m = output.match(/ANSWER:\s*(-?\d+)/i);
    return m !== null && m[1] === "36";
  },
};

/** Fixed system prompt — part of the determinism controls (no temperature knob exists). */
export const TIER2B_SYSTEM_PROMPT =
  "You are a measurement subject in a controlled experiment. Obtain every fact ONLY through the " +
  "`retrieve` tool of the context server — never from prior knowledge or assumptions. Do exactly " +
  "what the task asks, show the two numbers you used, and end your reply with a single final line " +
  "of the form `ANSWER: <integer>` and nothing after it.";
