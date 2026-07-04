/**
 * Context Manager — reference MCP facade (minimal surface).
 *
 * Implements ADR-0001: per-task snapshot isolation via view pinning.
 * Scope of this file: the facade *contract* and the pinning/identity/audit
 * seams. Storage, JWT keys, and OAuth introspection are left as typed TODOs.
 *
 * Design invariants (see ADR-0001):
 *  - Identity comes from the OAuth access token, never from a tool argument.
 *  - The pinned view travels as a request header (X-Context-View), injected by
 *    the MCP client/orchestrator — the model never sees or sets it.
 *  - `retrieve` resolves against the pinned manifest, never against "latest".
 *  - Every response carries version provenance; every call is audited.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

/** A frozen, content-addressed cut of ecosystem state for one task. */
interface Manifest {
  /** artifact_id -> pinned version + content hash at session-open time. */
  entries: Record<string, { version: string; contentHash: string }>;
  /** Merkle/aggregate root over entries; identifies the view uniquely. */
  root: string;
  /** Pin timestamp (used for as-of resolution of out-of-scope artifacts). */
  pinnedAt: string; // ISO-8601
}

/** Signed JWT payload carried in the X-Context-View header. */
interface ViewTokenClaims {
  sessionId: string;
  manifestRoot: string;
  sub: string; // bound caller identity, must match the OAuth token's sub
  iat: number;
}

/** Caller identity extracted from the OAuth access token. */
interface Caller {
  sub: string; // agent/role id, mapped to the auditor's registry
  scopes: string[]; // which facades/data this actor may read
}

interface RetrieveResult {
  content: string;
  artifactId: string;
  version: string;
  contentHash: string;
  /** true if a newer version exists than the pinned one (drift signal). */
  stale: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// Seams to implement (typed contracts only)
// ─────────────────────────────────────────────────────────────────────────────

interface ArtifactStore {
  /** Latest version + hash for every artifact in scope, at call time. */
  resolveLatest(scope: string[]): Promise<Manifest["entries"]>;
  /** Content for an exact (id, version) — content-addressed, immutable. */
  getByVersion(id: string, version: string): Promise<{ content: string; contentHash: string }>;
  /** Latest version id for an artifact (to compute the `stale` flag). */
  latestVersion(id: string): Promise<string>;
}

interface ViewTokens {
  sign(claims: ViewTokenClaims): string;
  /** Throws on bad signature/expiry. Returns the verified claims. */
  verify(token: string): ViewTokenClaims;
  /** Rehydrate the frozen manifest from its root (or a small server cache). */
  manifestForRoot(root: string): Promise<Manifest>;
  persistManifest(m: Manifest): Promise<void>;
}

interface Auditor {
  record(event: {
    sub: string;
    sessionId: string;
    manifestRoot: string;
    artifactId?: string;
    version?: string;
    contentHash?: string;
    action: "open" | "retrieve" | "refresh" | "close";
  }): Promise<void>;
}

// Injected by the host/runtime. TODO: wire concrete implementations.
declare const store: ArtifactStore;
declare const views: ViewTokens;
declare const audit: Auditor;

/** Pulls identity from the validated OAuth token on the current request. */
declare function callerFromRequest(): Caller; // TODO: OAuth introspection
/** Reads the X-Context-View header (client-injected, not a tool arg). */
declare function viewHeader(): string | undefined;

// ─────────────────────────────────────────────────────────────────────────────
// Facade
// ─────────────────────────────────────────────────────────────────────────────

const server = new McpServer({ name: "context-manager", version: "0.1.0" });

/**
 * open_context_session — freeze a consistent cut ONCE, return a signed view token.
 * The orchestrator calls this at task start and configures the sub-agent's MCP
 * client to send the returned token as X-Context-View on every subsequent call.
 */
server.tool(
  "open_context_session",
  {
    intent: z.string().describe("Short description of the task, for audit."),
    scope: z.array(z.string()).describe("Artifact ids/globs in scope for this task."),
  },
  async ({ intent, scope }) => {
    const caller = callerFromRequest();
    const entries = await store.resolveLatest(scope);
    const root = computeRoot(entries); // TODO: stable Merkle root over entries
    const sessionId = crypto.randomUUID();
    const manifest: Manifest = { entries, root, pinnedAt: new Date().toISOString() };

    await views.persistManifest(manifest);
    const viewToken = views.sign({ sessionId, manifestRoot: root, sub: caller.sub, iat: Date.now() });
    await audit.record({ sub: caller.sub, sessionId, manifestRoot: root, action: "open" });

    return jsonContent({ sessionId, viewToken, manifestRoot: root, intent });
  },
);

/**
 * retrieve — resolve against the PINNED manifest, never against latest.
 * Identity and view are taken from the auth token + header, not from arguments.
 */
server.tool(
  "retrieve",
  { artifactRef: z.string().describe("Artifact id to fetch within the pinned view.") },
  async ({ artifactRef }) => {
    const caller = callerFromRequest();
    const claims = views.verify(requireHeader());
    assertIdentityBound(caller, claims); // sub in token must match view token
    assertScope(caller, artifactRef); // server-side authz, do not trust the model

    const manifest = await views.manifestForRoot(claims.manifestRoot);
    const pinned = manifest.entries[artifactRef];
    if (!pinned) {
      // Out-of-scope artifact mid-task — apply ADR Open Question 1 policy here.
      // Default below: as-of resolution would go here; placeholder rejects.
      throw new Error(`artifact '${artifactRef}' not in pinned view ${claims.manifestRoot}`);
    }

    const { content, contentHash } = await store.getByVersion(artifactRef, pinned.version);
    const stale = (await store.latestVersion(artifactRef)) !== pinned.version;

    await audit.record({
      sub: caller.sub,
      sessionId: claims.sessionId,
      manifestRoot: claims.manifestRoot,
      artifactId: artifactRef,
      version: pinned.version,
      contentHash,
      action: "retrieve",
    });

    const result: RetrieveResult = { content, artifactId: artifactRef, version: pinned.version, contentHash, stale };
    return jsonContent(result);
  },
);

/**
 * refresh_view — explicit, opt-in. Produces a NEW consistent cut.
 * Expected only at a safe boundary (task DoD / deliberate checkpoint).
 */
server.tool(
  "refresh_view",
  { scope: z.array(z.string()).optional().describe("Defaults to the original scope (whole-view refresh).") },
  async ({ scope }) => {
    const caller = callerFromRequest();
    const old = views.verify(requireHeader());
    assertIdentityBound(caller, old);

    const prev = await views.manifestForRoot(old.manifestRoot);
    const effectiveScope = scope ?? Object.keys(prev.entries);
    const entries = await store.resolveLatest(effectiveScope);
    const root = computeRoot(entries);
    const manifest: Manifest = { entries, root, pinnedAt: new Date().toISOString() };

    await views.persistManifest(manifest);
    const viewToken = views.sign({ sessionId: old.sessionId, manifestRoot: root, sub: caller.sub, iat: Date.now() });
    await audit.record({ sub: caller.sub, sessionId: old.sessionId, manifestRoot: root, action: "refresh" });

    return jsonContent({ sessionId: old.sessionId, viewToken, manifestRoot: root });
  },
);

/** close_context_session — bookkeeping/audit close. (TTL also acceptable.) */
server.tool("close_context_session", {}, async () => {
  const caller = callerFromRequest();
  const claims = views.verify(requireHeader());
  assertIdentityBound(caller, claims);
  await audit.record({ sub: caller.sub, sessionId: claims.sessionId, manifestRoot: claims.manifestRoot, action: "close" });
  return jsonContent({ closed: claims.sessionId });
});

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function jsonContent(obj: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(obj) }] };
}
function requireHeader(): string {
  const h = viewHeader();
  if (!h) throw new Error("missing X-Context-View; open a context session first");
  return h;
}
function assertIdentityBound(caller: Caller, claims: ViewTokenClaims): void {
  if (caller.sub !== claims.sub) throw new Error("view token bound to a different identity");
}
function assertScope(caller: Caller, artifactRef: string): void {
  // TODO: server-side authz — never rely on the model to self-restrict.
  void caller; void artifactRef;
}
declare function computeRoot(entries: Manifest["entries"]): string; // TODO: stable Merkle root

export { server };
