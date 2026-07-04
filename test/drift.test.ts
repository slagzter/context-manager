import { describe, it, expect, beforeEach } from "vitest";
import { ContextManagerCore, IdentityError, ScopeError, ViewError, type Caller } from "../src/core";
import { InMemoryArtifactStore, HmacViewTokens, InMemoryAuditor } from "../src/memory";

const agentA: Caller = { sub: "agent:research", scopes: ["skill:retrieval", "doc:policy"] };
const agentB: Caller = { sub: "agent:writer", scopes: ["skill:retrieval", "doc:policy"] };

describe("snapshot-isolated context serving (drift + pinning)", () => {
  let store: InMemoryArtifactStore;
  let views: HmacViewTokens;
  let audit: InMemoryAuditor;
  let core: ContextManagerCore;

  beforeEach(() => {
    store = new InMemoryArtifactStore();
    views = new HmacViewTokens("test-secret");
    audit = new InMemoryAuditor();
    core = new ContextManagerCore(store, views, audit);
    store.publish("skill:retrieval", "v1", "PROCEDURE A");
    store.publish("doc:policy", "v1", "POLICY A");
  });

  it("serves the pinned version for the whole task even after a mid-task publish", async () => {
    const { viewToken } = await core.openSession(agentA, "task-1", ["skill:retrieval", "doc:policy"]);

    const before = await core.retrieve(agentA, viewToken, "skill:retrieval");
    expect(before.version).toBe("v1");
    expect(before.content).toBe("PROCEDURE A");
    expect(before.stale).toBe(false);

    // ── mid-task publication of v2 (the drift event) ──
    store.publish("skill:retrieval", "v2", "PROCEDURE B");

    const after = await core.retrieve(agentA, viewToken, "skill:retrieval");
    expect(after.version).toBe("v1"); // STILL v1 — no silent drift
    expect(after.content).toBe("PROCEDURE A");
    expect(after.stale).toBe(true); // but the agent is told a newer version exists
  });

  it("keeps a consistent cut across artifacts", async () => {
    const { viewToken } = await core.openSession(agentA, "task-2", ["skill:retrieval", "doc:policy"]);
    store.publish("skill:retrieval", "v2", "PROCEDURE B"); // bump only one artifact

    const a = await core.retrieve(agentA, viewToken, "skill:retrieval");
    const b = await core.retrieve(agentA, viewToken, "doc:policy");
    expect(a.version).toBe("v1");
    expect(b.version).toBe("v1"); // the related artifact is pinned at the SAME cut
  });

  it("produces an audit trail that proves which version was served", async () => {
    const { viewToken, manifestRoot } = await core.openSession(agentA, "task-3", ["skill:retrieval"]);
    await core.retrieve(agentA, viewToken, "skill:retrieval");
    store.publish("skill:retrieval", "v2", "PROCEDURE B");
    await core.retrieve(agentA, viewToken, "skill:retrieval");

    const retrieves = audit.log.filter((e) => e.action === "retrieve");
    expect(retrieves).toHaveLength(2);
    expect(retrieves.every((e) => e.version === "v1")).toBe(true);
    expect(new Set(retrieves.map((e) => e.contentHash)).size).toBe(1); // identical bytes both times
    expect(audit.log.find((e) => e.action === "open")?.manifestRoot).toBe(manifestRoot);
  });

  it("refresh_view advances to a new consistent cut, opt-in only", async () => {
    const opened = await core.openSession(agentA, "task-4", ["skill:retrieval"]);
    store.publish("skill:retrieval", "v2", "PROCEDURE B");

    const pinned = await core.retrieve(agentA, opened.viewToken, "skill:retrieval");
    expect(pinned.version).toBe("v1"); // not refreshed yet → still pinned

    const refreshed = await core.refreshView(agentA, opened.viewToken);
    const now = await core.retrieve(agentA, refreshed.viewToken, "skill:retrieval");
    expect(now.version).toBe("v2");
    expect(now.content).toBe("PROCEDURE B");
  });

  it("rejects a view token used by a different identity", async () => {
    const { viewToken } = await core.openSession(agentA, "task-5", ["skill:retrieval"]);
    await expect(core.retrieve(agentB, viewToken, "skill:retrieval")).rejects.toBeInstanceOf(IdentityError);
  });

  it("enforces scope server-side (the model cannot self-authorize)", async () => {
    store.publish("skill:secret", "v1", "TOP SECRET");
    const { viewToken } = await core.openSession(agentA, "task-6", ["skill:retrieval"]);
    await expect(core.retrieve(agentA, viewToken, "skill:secret")).rejects.toBeInstanceOf(ScopeError);
  });

  it("rejects an out-of-view artifact even when authorized (default reject policy)", async () => {
    const admin: Caller = { sub: "agent:research", scopes: ["*"] };
    store.publish("skill:secret", "v1", "TOP SECRET");
    const { viewToken } = await core.openSession(admin, "task-7", ["skill:retrieval"]);
    await expect(core.retrieve(admin, viewToken, "skill:secret")).rejects.toBeInstanceOf(ViewError);
  });
});
