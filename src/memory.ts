import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  type ArtifactStore,
  type ViewTokens,
  type Auditor,
  type Manifest,
  type ManifestEntry,
  type ViewTokenClaims,
  type AuditEvent,
  ViewError,
} from "./core";

/** Append-only store with full version history. Latest = last appended. */
export class InMemoryArtifactStore implements ArtifactStore {
  private versions = new Map<string, Array<{ version: string; content: string; contentHash: string }>>();

  /** Test/admin hook: publish a new immutable version of an artifact. */
  publish(id: string, version: string, content: string): void {
    const contentHash = createHash("sha256").update(content).digest("hex");
    const arr = this.versions.get(id) ?? [];
    arr.push({ version, content, contentHash });
    this.versions.set(id, arr);
  }

  async resolveLatest(scope: string[]): Promise<Record<string, ManifestEntry>> {
    const out: Record<string, ManifestEntry> = {};
    for (const id of scope) {
      const arr = this.versions.get(id);
      if (!arr || arr.length === 0) throw new ViewError(`unknown artifact '${id}'`);
      const last = arr[arr.length - 1];
      out[id] = { version: last.version, contentHash: last.contentHash };
    }
    return out;
  }

  async getByVersion(id: string, version: string) {
    const found = (this.versions.get(id) ?? []).find((v) => v.version === version);
    if (!found) throw new ViewError(`unknown version ${id}@${version}`);
    return { content: found.content, contentHash: found.contentHash };
  }

  async latestVersion(id: string): Promise<string> {
    const arr = this.versions.get(id) ?? [];
    if (arr.length === 0) throw new ViewError(`unknown artifact '${id}'`);
    return arr[arr.length - 1].version;
  }
}

/**
 * HMAC-signed view tokens + in-memory manifest map.
 * Production: swap for a real JWT (jose) and a content-addressed manifest store.
 */
export class HmacViewTokens implements ViewTokens {
  private manifests = new Map<string, Manifest>();
  constructor(private secret: string) {}

  sign(claims: ViewTokenClaims): string {
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const sig = createHmac("sha256", this.secret).update(payload).digest("base64url");
    return `${payload}.${sig}`;
  }

  verify(token: string): ViewTokenClaims {
    const [payload, sig] = token.split(".");
    if (!payload || !sig) throw new ViewError("malformed view token");
    const expected = createHmac("sha256", this.secret).update(payload).digest("base64url");
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new ViewError("invalid view token signature");
    return JSON.parse(Buffer.from(payload, "base64url").toString());
  }

  async persistManifest(m: Manifest): Promise<void> {
    this.manifests.set(m.root, m);
  }

  async manifestForRoot(root: string): Promise<Manifest> {
    const m = this.manifests.get(root);
    if (!m) throw new ViewError(`unknown manifest root ${root}`);
    return m;
  }
}

export class InMemoryAuditor implements Auditor {
  readonly log: AuditEvent[] = [];
  async record(e: AuditEvent): Promise<void> {
    this.log.push(e);
  }
}
