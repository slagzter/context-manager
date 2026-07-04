import { randomUUID } from "node:crypto";
import type { ArtifactStore, Auditor, Caller, RetrieveResult } from "./core";

/**
 * ANTI-PATTERN baseline — for the negative-control test only.
 *
 * Resolves every `retrieve` against the store's LATEST version: no pinning, no
 * frozen manifest. This is exactly the design ContextManagerCore replaces, and
 * it reproduces the drift bug on purpose. Do not use in production.
 */
export class LatestOnlyContextManager {
  constructor(
    private store: ArtifactStore,
    private audit: Auditor,
  ) {}

  async openSession(caller: Caller, intent: string, scope: string[]) {
    const sessionId = randomUUID();
    await this.audit.record({
      sub: caller.sub,
      sessionId,
      manifestRoot: "(none)",
      action: "open",
      at: new Date().toISOString(),
    });
    return { sessionId, scope, intent };
  }

  async retrieve(caller: Caller, sessionId: string, artifactRef: string): Promise<RetrieveResult> {
    // ── the bug: always resolves whatever is latest *right now* ──
    const version = await this.store.latestVersion(artifactRef);
    const { content, contentHash } = await this.store.getByVersion(artifactRef, version);
    await this.audit.record({
      sub: caller.sub,
      sessionId,
      manifestRoot: "(none)",
      artifactId: artifactRef,
      version,
      contentHash,
      action: "retrieve",
      at: new Date().toISOString(),
    });
    return { content, artifactId: artifactRef, version, contentHash, stale: false };
  }
}
