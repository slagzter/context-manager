import { describe, it, expect, beforeEach } from "vitest";
import { LatestOnlyContextManager } from "../src/naive";
import { InMemoryArtifactStore, InMemoryAuditor } from "../src/memory";
import type { Caller } from "../src/core";

const agentA: Caller = { sub: "agent:research", scopes: ["skill:retrieval"] };

// The mirror image of drift.test.ts: same scenario, no pinning → the bug appears.
describe("negative control — WITHOUT pinning the bug reproduces", () => {
  let store: InMemoryArtifactStore;
  let audit: InMemoryAuditor;

  beforeEach(() => {
    store = new InMemoryArtifactStore();
    audit = new InMemoryAuditor();
    store.publish("skill:retrieval", "v1", "PROCEDURE A");
  });

  it("drifts to v2 mid-task when resolving latest", async () => {
    const naive = new LatestOnlyContextManager(store, audit);
    const s = await naive.openSession(agentA, "task", ["skill:retrieval"]);

    const before = await naive.retrieve(agentA, s.sessionId, "skill:retrieval");
    expect(before.version).toBe("v1");

    // ── same mid-task publication as the pinned test ──
    store.publish("skill:retrieval", "v2", "PROCEDURE B");

    const after = await naive.retrieve(agentA, s.sessionId, "skill:retrieval");
    expect(after.version).toBe("v2"); // ← the bug: content changed under the running task
    expect(after.content).toBe("PROCEDURE B");
  });

  it("leaves an audit trail that cannot prove consistency", async () => {
    const naive = new LatestOnlyContextManager(store, audit);
    const s = await naive.openSession(agentA, "task", ["skill:retrieval"]);
    await naive.retrieve(agentA, s.sessionId, "skill:retrieval");
    store.publish("skill:retrieval", "v2", "PROCEDURE B");
    await naive.retrieve(agentA, s.sessionId, "skill:retrieval");

    const versions = new Set(audit.log.filter((e) => e.action === "retrieve").map((e) => e.version));
    expect(versions).toEqual(new Set(["v1", "v2"])); // two versions within ONE session
  });
});
