// Tier 3 — overhead of pinning vs latest-only, measured on the REAL core
// (node:crypto HMAC + sha256). Answers: "what does correctness cost per call?"

import { ContextManagerCore, type Caller } from "../core";
import { LatestOnlyContextManager } from "../naive";
import { InMemoryArtifactStore, HmacViewTokens, InMemoryAuditor } from "../memory";

export interface BenchResult {
  op: string;
  iterations: number;
  nsPerOp: number;
  opsPerSec: number;
}

function time(label: string, iterations: number, fn: () => Promise<void>): Promise<BenchResult> {
  return (async () => {
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < iterations; i++) await fn();
    const t1 = process.hrtime.bigint();
    const ns = Number(t1 - t0);
    const nsPerOp = ns / iterations;
    return { op: label, iterations, nsPerOp, opsPerSec: 1e9 / nsPerOp };
  })();
}

export async function runBench(iterations = 200_000, warmup = 20_000): Promise<BenchResult[]> {
  const agent: Caller = { sub: "agent:bench", scopes: ["skill:a", "skill:b", "doc:c"] };
  const scope = ["skill:a", "skill:b", "doc:c"];

  const store = new InMemoryArtifactStore();
  store.publish("skill:a", "v1", "A".repeat(400));
  store.publish("skill:b", "v1", "B".repeat(400));
  store.publish("doc:c", "v1", "C".repeat(400));

  const audit = new InMemoryAuditor();
  const core = new ContextManagerCore(store, new HmacViewTokens("bench-secret"), audit);
  const naive = new LatestOnlyContextManager(store, audit);

  const { viewToken } = await core.openSession(agent, "bench", scope);
  const naiveSession = await naive.openSession(agent, "bench", scope);

  // Warmup (JIT).
  for (let i = 0; i < warmup; i++) {
    await core.retrieve(agent, viewToken, "skill:a");
    await naive.retrieve(agent, naiveSession.sessionId, "skill:a");
  }

  const pinned = await time("retrieve (pinned)", iterations, async () => {
    await core.retrieve(agent, viewToken, "skill:a");
  });
  const latest = await time("retrieve (latest-only)", iterations, async () => {
    await naive.retrieve(agent, naiveSession.sessionId, "skill:a");
  });
  const open = await time("open_context_session (once/task)", Math.max(10_000, iterations / 20), async () => {
    await core.openSession(agent, "bench", scope);
  });

  return [pinned, latest, open];
}
