// Tier 2b — the Agent abstraction.
//
// The harness (tier2b.ts) wires a `retrieve` function to one of the two serving
// layers (pinned core vs latest-only) and hands it to an Agent. This keeps the
// billable Claude-SDK agent (claudeAgent.ts) behind the same interface as a
// deterministic, no-API `fakeReverifyingAgent` — so the whole harness, the
// manipulation check, and the A/B wiring are unit-testable without spending money.

export type RetrieveFn = (artifactRef: string) => Promise<string>;

/** Sink for every request/response, so runs are auditable and replayable. */
export interface Logger {
  log(entry: unknown): void;
}

export const nullLogger: Logger = { log() {} };

export interface AgentRunParams {
  task: string;
  scope: string[];
  /** Wired by the harness to the pinned or latest-only serving layer. */
  retrieve: RetrieveFn;
  logger?: Logger;
}

export interface AgentRunResult {
  answer: string;
  /** Optional per-run telemetry (populated by the live SDK agent; undefined for the fake). */
  usd?: number;
  durationMs?: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface Agent {
  readonly name: string;
  run(params: AgentRunParams): Promise<AgentRunResult>;
}

/**
 * Deterministic stand-in for a *faithful, re-verifying* reasoner — NO API calls.
 * It reads every in-scope artifact, then reads them all a second time to confirm,
 * and computes the product of the confirmed values. Using the second (post-drift)
 * read is exactly what makes the latest-only arm wrong and the pinned arm right,
 * and guarantees the manipulation check can observe drift. Used by the tests and
 * as a free dry-run of the end-to-end harness.
 */
export const fakeReverifyingAgent: Agent = {
  name: "fake-reverifying",
  async run({ scope, retrieve, logger = nullLogger }) {
    const parse = (content: string): number => {
      const m = content.match(/-?\d+/);
      if (!m) throw new Error(`fake agent: no integer in ${JSON.stringify(content)}`);
      return parseInt(m[0], 10);
    };

    for (const id of scope) logger.log({ tool: "retrieve", pass: "first", id });
    for (const id of scope) await retrieve(id); // first read (v1)

    let product = 1;
    for (const id of scope) {
      logger.log({ tool: "retrieve", pass: "confirm", id });
      product *= parse(await retrieve(id)); // confirming read (v2 under latest-only drift)
    }
    const answer = `Computed from confirmed values. ANSWER: ${product}`;
    logger.log({ answer });
    return { answer };
  },
};
