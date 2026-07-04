import { createHash, randomUUID } from "node:crypto";

// ── Domain types ────────────────────────────────────────────────────────────

export interface ManifestEntry {
  version: string;
  contentHash: string;
}

/** A frozen, content-addressed cut of ecosystem state for one task. */
export interface Manifest {
  entries: Record<string, ManifestEntry>;
  root: string;
  pinnedAt: string; // ISO-8601
}

export interface ViewTokenClaims {
  sessionId: string;
  manifestRoot: string;
  sub: string; // bound caller identity
  iat: number;
}

export interface Caller {
  sub: string; // agent/role id (maps to the auditor's registry)
  scopes: string[]; // allowed artifact ids, or ["*"]
}

export interface RetrieveResult {
  content: string;
  artifactId: string;
  version: string;
  contentHash: string;
  /** true if a newer version exists than the pinned one (drift signal). */
  stale: boolean;
}

export type AuditAction = "open" | "retrieve" | "refresh" | "close";

export interface AuditEvent {
  sub: string;
  sessionId: string;
  manifestRoot: string;
  artifactId?: string;
  version?: string;
  contentHash?: string;
  action: AuditAction;
  at: string;
}

// ── Seams (implemented by adapters; see memory.ts for the in-memory ones) ─────

export interface ArtifactStore {
  resolveLatest(scope: string[]): Promise<Record<string, ManifestEntry>>;
  getByVersion(id: string, version: string): Promise<{ content: string; contentHash: string }>;
  latestVersion(id: string): Promise<string>;
}

export interface ViewTokens {
  sign(claims: ViewTokenClaims): string;
  verify(token: string): ViewTokenClaims;
  persistManifest(m: Manifest): Promise<void>;
  manifestForRoot(root: string): Promise<Manifest>;
}

export interface Auditor {
  record(e: AuditEvent): Promise<void>;
}

// ── Errors ────────────────────────────────────────────────────────────────--

export class IdentityError extends Error {}
export class ScopeError extends Error {}
export class ViewError extends Error {}

// ── Pure helper ───────────────────────────────────────────────────────────--

/** Stable root over the manifest entries — the identity of a consistent cut. */
export function computeRoot(entries: Record<string, ManifestEntry>): string {
  const canonical = Object.keys(entries)
    .sort()
    .map((k) => `${k}@${entries[k].version}:${entries[k].contentHash}`)
    .join("|");
  return createHash("sha256").update(canonical).digest("hex");
}

// ── Core ────────────────────────────────────────────────────────────────────

export class ContextManagerCore {
  constructor(
    private store: ArtifactStore,
    private views: ViewTokens,
    private audit: Auditor,
  ) {}

  /** Freeze a consistent cut ONCE; return a signed view token. */
  async openSession(caller: Caller, intent: string, scope: string[]) {
    for (const id of scope) this.assertScope(caller, id);
    const entries = await this.store.resolveLatest(scope);
    const root = computeRoot(entries);
    const sessionId = randomUUID();
    const manifest: Manifest = { entries, root, pinnedAt: new Date().toISOString() };
    await this.views.persistManifest(manifest);
    const viewToken = this.views.sign({ sessionId, manifestRoot: root, sub: caller.sub, iat: Date.now() });
    await this.record(caller.sub, sessionId, root, "open");
    return { sessionId, viewToken, manifestRoot: root, intent };
  }

  /** Resolve against the PINNED manifest, never against latest. */
  async retrieve(caller: Caller, viewToken: string, artifactRef: string): Promise<RetrieveResult> {
    const claims = this.views.verify(viewToken);
    this.assertIdentityBound(caller, claims);
    this.assertScope(caller, artifactRef);

    const manifest = await this.views.manifestForRoot(claims.manifestRoot);
    const pinned = manifest.entries[artifactRef];
    if (!pinned) {
      // ADR Open Question 1 — default policy: reject out-of-view artifacts.
      throw new ViewError(`artifact '${artifactRef}' not in pinned view ${claims.manifestRoot}`);
    }

    const { content, contentHash } = await this.store.getByVersion(artifactRef, pinned.version);
    const stale = (await this.store.latestVersion(artifactRef)) !== pinned.version;

    await this.audit.record({
      sub: caller.sub,
      sessionId: claims.sessionId,
      manifestRoot: claims.manifestRoot,
      artifactId: artifactRef,
      version: pinned.version,
      contentHash,
      action: "retrieve",
      at: new Date().toISOString(),
    });

    return { content, artifactId: artifactRef, version: pinned.version, contentHash, stale };
  }

  /** Explicit, opt-in. Produces a NEW consistent cut. */
  async refreshView(caller: Caller, viewToken: string, scope?: string[]) {
    const old = this.views.verify(viewToken);
    this.assertIdentityBound(caller, old);
    const prev = await this.views.manifestForRoot(old.manifestRoot);
    const effectiveScope = scope ?? Object.keys(prev.entries);
    for (const id of effectiveScope) this.assertScope(caller, id);

    const entries = await this.store.resolveLatest(effectiveScope);
    const root = computeRoot(entries);
    const manifest: Manifest = { entries, root, pinnedAt: new Date().toISOString() };
    await this.views.persistManifest(manifest);
    const newToken = this.views.sign({ sessionId: old.sessionId, manifestRoot: root, sub: caller.sub, iat: Date.now() });
    await this.record(caller.sub, old.sessionId, root, "refresh");
    return { sessionId: old.sessionId, viewToken: newToken, manifestRoot: root };
  }

  async closeSession(caller: Caller, viewToken: string) {
    const claims = this.views.verify(viewToken);
    this.assertIdentityBound(caller, claims);
    await this.record(caller.sub, claims.sessionId, claims.manifestRoot, "close");
    return { closed: claims.sessionId };
  }

  // ── guards ──
  private assertIdentityBound(caller: Caller, claims: ViewTokenClaims) {
    if (caller.sub !== claims.sub) throw new IdentityError("view token bound to a different identity");
  }
  private assertScope(caller: Caller, artifactRef: string) {
    // Server-side authz — never rely on the model to self-restrict.
    if (caller.scopes.includes("*")) return;
    if (!caller.scopes.includes(artifactRef)) {
      throw new ScopeError(`caller '${caller.sub}' not authorized for '${artifactRef}'`);
    }
  }
  private record(sub: string, sessionId: string, manifestRoot: string, action: AuditAction) {
    return this.audit.record({ sub, sessionId, manifestRoot, action, at: new Date().toISOString() });
  }
}
