// Tier 3 — browser-safe overhead illustration.
//
// node:crypto is unavailable in the browser, so this mirrors the *shape* of the
// pinned vs latest paths using a fast synchronous hash (FNV-1a). It measures the
// structural overhead of pinning (manifest resolve + token verify + stale check),
// which is what "pinning overhead" means. Canonical numbers with real HMAC/sha256
// come from the Node `npm run bench`. Both agree: the overhead is microseconds.

function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

interface Version {
  version: string;
  content: string;
  contentHash: string;
}

export interface BrowserBenchResult {
  pinnedNsPerOp: number;
  latestNsPerOp: number;
  openNsPerOp: number;
  overheadNs: number;
  overheadPct: number;
  iterations: number;
}

export function runBrowserBench(iterations = 120_000, warmup = 20_000): BrowserBenchResult {
  const store = new Map<string, Version[]>();
  const publish = (id: string, version: string, content: string) => {
    const arr = store.get(id) ?? [];
    arr.push({ version, content, contentHash: fnv1a(content) });
    store.set(id, arr);
  };
  publish("skill:a", "v1", "A".repeat(400));

  const manifests = new Map<string, Record<string, { version: string; contentHash: string }>>();
  const audit: unknown[] = [];

  // ── pinned path: sign a view token, resolve against a frozen manifest ──
  const sign = (payload: string) => `${payload}.${fnv1a(payload + "secret")}`;
  const verify = (token: string) => {
    const [p, sig] = token.split(".");
    if (sig !== fnv1a(p + "secret")) throw new Error("bad token");
    return JSON.parse(atob(p));
  };
  const openSession = (): string => {
    const latest = store.get("skill:a")!.at(-1)!;
    const entries = { "skill:a": { version: latest.version, contentHash: latest.contentHash } };
    const root = fnv1a(JSON.stringify(entries));
    manifests.set(root, entries);
    return sign(btoa(JSON.stringify({ sessionId: "s", manifestRoot: root, sub: "agent" })));
  };
  const token = openSession();

  const retrievePinned = () => {
    const claims = verify(token);
    const pinned = manifests.get(claims.manifestRoot)!["skill:a"];
    const v = store.get("skill:a")!.find((x) => x.version === pinned.version)!;
    const stale = store.get("skill:a")!.at(-1)!.version !== pinned.version;
    audit.push({ v: v.version, stale });
    audit.pop();
  };
  const retrieveLatest = () => {
    const v = store.get("skill:a")!.at(-1)!;
    audit.push({ v: v.version });
    audit.pop();
  };

  for (let i = 0; i < warmup; i++) {
    retrievePinned();
    retrieveLatest();
  }

  const timePinned = performance.now();
  for (let i = 0; i < iterations; i++) retrievePinned();
  const pinnedNs = ((performance.now() - timePinned) * 1e6) / iterations;

  const timeLatest = performance.now();
  for (let i = 0; i < iterations; i++) retrieveLatest();
  const latestNs = ((performance.now() - timeLatest) * 1e6) / iterations;

  const openIters = 20_000;
  const timeOpen = performance.now();
  for (let i = 0; i < openIters; i++) openSession();
  const openNs = ((performance.now() - timeOpen) * 1e6) / openIters;

  return {
    pinnedNsPerOp: pinnedNs,
    latestNsPerOp: latestNs,
    openNsPerOp: openNs,
    overheadNs: pinnedNs - latestNs,
    overheadPct: ((pinnedNs - latestNs) / latestNs) * 100,
    iterations,
  };
}
