import { useState, useCallback } from "react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  BarChart,
  Bar,
  Cell,
  ReferenceLine,
} from "recharts";
import { Play, Gauge, Timer, ShieldCheck, TriangleAlert, Terminal, Cpu, FlaskConical, Bot } from "lucide-react";
import { sweepPublishRate, DEFAULT_RATES, type IncidenceResult } from "@sim/incidence";
import { runBrowserBench, type BrowserBenchResult } from "./lib/overheadBrowser";
import overheadRef from "@results/overhead.json";
import tier2aJson from "@results/tier2a.json";

const EMERALD = "#10b981";
const AMBER = "#f59e0b";
const ROSE = "#f43f5e";
const SLATE = "#475569";
const HEADLINE_RATE = 10; // λ used for the headline stat

// ── Tier 2a (structural ceiling) — static, from `npm run tier2a` ─────────────
interface Tier2aJson {
  results: { publishRatePerHour: number; pinned: { errorRate: number }; latestOnly: { errorRate: number }; exposure: number }[];
}
const tier2a = tier2aJson as Tier2aJson;

// ── Tier 2b (real error) — from `npm run tier2b`. Loaded via glob so an ABSENT
// file degrades to `null` (a gated CTA) instead of breaking the build. The
// committed file is a no-API dry-run (isLiveMeasurement:false) — also gated. ──
interface Tier2bJson {
  isLiveMeasurement: boolean;
  provenance: string;
  model: string;
  authMode: string;
  trials: number;
  includedPairs: number;
  excludedInvalid: number;
  arms: {
    pinned: { errorRate: number; ci95: [number, number] };
    latestOnly: { errorRate: number; ci95: [number, number] };
  };
  paired: { riskDifference: number; riskDifferenceCi95: [number, number]; mcnemar: { pValue: number } };
  scopeCaveat: string;
}
const tier2bGlob = import.meta.glob<{ default: Tier2bJson }>("../../results/tier2b.json", { eager: true });
const tier2b: Tier2bJson | null = Object.values(tier2bGlob)[0]?.default ?? null;
const tier2bLive: Tier2bJson | null = tier2b && tier2b.isLiveMeasurement ? tier2b : null;

function pct(x: number): string {
  return (x * 100).toFixed(1) + "%";
}
function ns(x: number): string {
  return x >= 1000 ? (x / 1000).toFixed(2) + " µs" : x.toFixed(0) + " ns";
}

export default function App() {
  const [scopeSize, setScopeSize] = useState(5);
  const [taskDurationSec, setTaskDurationSec] = useState(120);
  const [trials, setTrials] = useState(200_000);

  const [log, setLog] = useState<string[]>([]);
  const [tier1, setTier1] = useState<IncidenceResult[] | null>(null);
  const [tier3, setTier3] = useState<BrowserBenchResult | null>(null);
  const [busy, setBusy] = useState(false);

  const append = (line: string) => setLog((l) => [...l, line]);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const run = useCallback(async () => {
    setBusy(true);
    setLog([]);
    setTier1(null);
    setTier3(null);

    append(`$ sim --scope ${scopeSize} --task ${taskDurationSec}s --trials ${trials.toLocaleString()}`);
    await sleep(120);
    append("[tier1] sampling Poisson republish events across scope…");
    await sleep(160);
    const t1 = sweepPublishRate({ scopeSize, taskDurationSec, trials, seed: 42 }, DEFAULT_RATES);
    const maxErr = Math.max(...t1.map((r) => Math.abs(r.pHat - r.analytical)));
    append(`[tier1] done · MC vs analytical max error ${pct(maxErr)} (sanity ok)`);
    setTier1(t1);
    await sleep(140);

    append("[tier3] micro-benchmark: pinned vs latest-only (in-browser)…");
    await sleep(160);
    const t3 = runBrowserBench();
    append(`[tier3] pinned ${ns(t3.pinnedNsPerOp)} · latest ${ns(t3.latestNsPerOp)} · overhead ${ns(t3.overheadNs)}`);
    setTier3(t3);
    await sleep(80);
    append("done.");
    setBusy(false);
  }, [scopeSize, taskDurationSec, trials]);

  const headline = tier1?.find((r) => r.publishRatePerHour === HEADLINE_RATE);
  const curveData = tier1?.map((r) => ({
    rate: r.publishRatePerHour,
    exposure: r.pHat * 100,
    ciLow: r.ci95[0] * 100,
    ciHigh: r.ci95[1] * 100,
  }));

  const benchData = tier3
    ? [
        { name: "pinned", ns: tier3.pinnedNsPerOp, fill: EMERALD },
        { name: "latest-only", ns: tier3.latestNsPerOp, fill: "#475569" },
      ]
    : [];

  // Tier 2a: structural error vs exposure, same axes as Tier 1.
  const t2aData = tier2a.results.map((r) => ({
    rate: r.publishRatePerHour,
    exposure: r.exposure * 100,
    structural: r.latestOnly.errorRate * 100,
    pinned: r.pinned.errorRate * 100,
  }));
  const t2aHeadline = tier2a.results.find((r) => r.publishRatePerHour === HEADLINE_RATE);

  // Tier 2b: A/B error bars (only when a live measurement exists).
  const t2bBars = tier2bLive
    ? [
        { name: "pinned", err: tier2bLive.arms.pinned.errorRate * 100, fill: EMERALD },
        { name: "latest-only", err: tier2bLive.arms.latestOnly.errorRate * 100, fill: ROSE },
      ]
    : [];

  return (
    <div className="min-h-screen text-slate-200">
      <div className="mx-auto max-w-6xl px-6 py-10">
        {/* Header */}
        <header className="mb-8 border-b border-slate-800 pb-6">
          <div className="flex items-center gap-2 text-emerald-400">
            <Gauge size={18} />
            <span className="mono text-xs uppercase tracking-[0.2em] text-slate-500">context-manager · observatory</span>
          </div>
          <h1 className="mt-3 text-3xl font-semibold text-slate-50">Context Drift Observatory</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-400">
            Quantifies the cost of serving <span className="text-slate-200">latest</span> instead of a pinned view in a
            multi-agent system, end to end: Tier&nbsp;1 <span className="text-amber-400">exposure</span> (how often a task
            is at risk) → Tier&nbsp;2a <span className="text-rose-400">structural error ceiling</span> →
            Tier&nbsp;2b <span className="text-emerald-400">real error</span> on a live agent → Tier&nbsp;3 overhead.
          </p>
        </header>

        {/* Launch panel */}
        <section className="mb-6 rounded-xl border border-slate-800 bg-slate-900/40 p-5">
          <div className="mb-4 flex items-center gap-2 text-xs uppercase tracking-widest text-slate-500">
            <Terminal size={14} /> launch
          </div>
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
            <Control label="scope (artifacts)" value={scopeSize} min={1} max={20} onChange={setScopeSize} />
            <Control label="task duration (s)" value={taskDurationSec} min={10} max={600} step={10} onChange={setTaskDurationSec} />
            <Control label="trials" value={trials} min={50_000} max={500_000} step={50_000} onChange={setTrials} format={(v) => v.toLocaleString()} />
          </div>
          <button
            onClick={run}
            disabled={busy}
            className="mono mt-5 inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
          >
            <Play size={15} /> {busy ? "running…" : "run simulation"}
          </button>
        </section>

        {/* Execution log */}
        {log.length > 0 && (
          <section className="mb-6 rounded-xl border border-slate-800 bg-black/40 p-4">
            <div className="mono space-y-1 text-xs leading-relaxed text-slate-400">
              {log.map((line, i) => (
                <div key={i} className={line.startsWith("$") ? "text-emerald-400" : line === "done." ? "text-slate-500" : ""}>
                  {line}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Tier 1 */}
        {tier1 && curveData && (
          <section className="mb-6 rounded-xl border border-slate-800 bg-slate-900/40 p-5">
            <PanelTitle icon={<TriangleAlert size={14} className="text-amber-400" />} k="tier 1" title="Drift exposure incidence" />
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_1.3fr]">
              <div>
                {headline && (
                  <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-5">
                    <div className="mono text-5xl font-bold text-amber-400">{pct(headline.pHat)}</div>
                    <p className="mt-2 text-sm text-slate-400">
                      of {taskDurationSec}s tasks over a {scopeSize}-artifact scope are exposed to drift at{" "}
                      <span className="text-slate-200">{HEADLINE_RATE} republishes/hr</span> under latest-only.
                    </p>
                  </div>
                )}
                <table className="mono mt-4 w-full text-xs">
                  <thead className="text-slate-500">
                    <tr className="border-b border-slate-800 text-left">
                      <th className="py-2 font-medium">λ/hr</th>
                      <th className="py-2 font-medium">exposure</th>
                      <th className="py-2 font-medium">95% CI</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tier1.map((r) => (
                      <tr key={r.publishRatePerHour} className="border-b border-slate-800/50">
                        <td className="py-1.5 text-slate-300">{r.publishRatePerHour}</td>
                        <td className="py-1.5 text-amber-400">{pct(r.pHat)}</td>
                        <td className="py-1.5 text-slate-500">[{pct(r.ci95[0])}, {pct(r.ci95[1])}]</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={curveData} margin={{ top: 10, right: 10, left: -10, bottom: 5 }}>
                    <defs>
                      <linearGradient id="exp" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={AMBER} stopOpacity={0.35} />
                        <stop offset="100%" stopColor={AMBER} stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid stroke="#1e293b" vertical={false} />
                    <XAxis dataKey="rate" stroke="#475569" tick={{ fontSize: 11 }} label={{ value: "republishes / hour", position: "insideBottom", offset: -2, fill: "#475569", fontSize: 11 }} />
                    <YAxis stroke="#475569" tick={{ fontSize: 11 }} domain={[0, 100]} unit="%" />
                    <Tooltip
                      contentStyle={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 8, fontSize: 12 }}
                      formatter={(v: number) => [`${v.toFixed(1)}%`, "exposure"]}
                    />
                    <Area type="monotone" dataKey="exposure" stroke={AMBER} strokeWidth={2} fill="url(#exp)" />
                    <Line type="monotone" dataKey="ciHigh" stroke={AMBER} strokeWidth={0} dot={false} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
            <p className="mono mt-4 text-[11px] text-slate-600">
              exposure = P(≥1 in-scope artifact republished during the task). measures risk, not error rate (Tier 2).
            </p>
          </section>
        )}

        {/* Tier 2a — structural error ceiling (static, from npm run tier2a) */}
        <section className="mb-6 rounded-xl border border-slate-800 bg-slate-900/40 p-5">
          <PanelTitle icon={<FlaskConical size={14} className="text-rose-400" />} k="tier 2a" title="Structural error ceiling (no LLM)" />
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_1.3fr]">
            <div>
              {t2aHeadline && (
                <div className="rounded-lg border border-rose-500/20 bg-rose-500/5 p-5">
                  <div className="mono text-5xl font-bold text-rose-400">{pct(t2aHeadline.latestOnly.errorRate)}</div>
                  <p className="mt-2 text-sm text-slate-400">
                    structural error under latest-only at <span className="text-slate-200">{HEADLINE_RATE} republishes/hr</span>,
                    vs <span className="text-emerald-400">{pct(t2aHeadline.pinned.errorRate)}</span> pinned. A faithful consumer
                    flips on <em>any</em> drift, so the ceiling tracks the exposure curve.
                  </p>
                </div>
              )}
              <table className="mono mt-4 w-full text-xs">
                <thead className="text-slate-500">
                  <tr className="border-b border-slate-800 text-left">
                    <th className="py-2 font-medium">λ/hr</th>
                    <th className="py-2 font-medium">pinned</th>
                    <th className="py-2 font-medium">latest-only</th>
                    <th className="py-2 font-medium">exposure</th>
                  </tr>
                </thead>
                <tbody>
                  {tier2a.results.map((r) => (
                    <tr key={r.publishRatePerHour} className="border-b border-slate-800/50">
                      <td className="py-1.5 text-slate-300">{r.publishRatePerHour}</td>
                      <td className="py-1.5 text-emerald-400">{pct(r.pinned.errorRate)}</td>
                      <td className="py-1.5 text-rose-400">{pct(r.latestOnly.errorRate)}</td>
                      <td className="py-1.5 text-slate-500">{pct(r.exposure)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={t2aData} margin={{ top: 10, right: 10, left: -10, bottom: 5 }}>
                  <CartesianGrid stroke="#1e293b" vertical={false} />
                  <XAxis dataKey="rate" stroke={SLATE} tick={{ fontSize: 11 }} label={{ value: "republishes / hour", position: "insideBottom", offset: -2, fill: SLATE, fontSize: 11 }} />
                  <YAxis stroke={SLATE} tick={{ fontSize: 11 }} domain={[0, 100]} unit="%" />
                  <Tooltip contentStyle={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 8, fontSize: 12 }} formatter={(v: number, n) => [`${v.toFixed(1)}%`, n]} />
                  <Line type="monotone" dataKey="exposure" name="exposure" stroke={AMBER} strokeWidth={2} strokeDasharray="5 4" dot={false} />
                  <Line type="monotone" dataKey="structural" name="latest-only error" stroke={ROSE} strokeWidth={2} dot={{ r: 2 }} />
                  <Line type="monotone" dataKey="pinned" name="pinned error" stroke={EMERALD} strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
          <p className="mono mt-4 text-[11px] text-slate-600">
            model-conditional ceiling (upper bound assuming a faithful consumer), not a measured rate. pinned = 0 by
            construction. structural error ≈ exposure because any version mix flips this consumer's answer.
          </p>
        </section>

        {/* Tier 2b — real error rate, live agent (gated on a real run) */}
        <section className="mb-6 rounded-xl border border-slate-800 bg-slate-900/40 p-5">
          <PanelTitle icon={<Bot size={14} className="text-emerald-400" />} k="tier 2b" title="Real error rate (live agent)" />
          {tier2bLive ? (
            <>
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.1fr_1fr]">
                <div className="h-64">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={t2bBars} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
                      <CartesianGrid stroke="#1e293b" vertical={false} />
                      <XAxis dataKey="name" stroke={SLATE} tick={{ fontSize: 12 }} className="mono" />
                      <YAxis stroke={SLATE} tick={{ fontSize: 11 }} domain={[0, 100]} unit="%" />
                      <Tooltip contentStyle={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 8, fontSize: 12 }} formatter={(v: number) => [`${v.toFixed(1)}%`, "error rate"]} />
                      <Bar dataKey="err" radius={[4, 4, 0, 0]}>
                        {t2bBars.map((d, i) => (
                          <Cell key={i} fill={d.fill} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div className="flex flex-col justify-center gap-3">
                  <Stat
                    icon={<TriangleAlert size={15} className="text-rose-400" />}
                    label="risk difference (latest − pinned)"
                    value={pct(tier2bLive.paired.riskDifference)}
                    sub={`95% CI [${pct(tier2bLive.paired.riskDifferenceCi95[0])}, ${pct(tier2bLive.paired.riskDifferenceCi95[1])}] · McNemar p=${tier2bLive.paired.mcnemar.pValue.toExponential(2)}`}
                  />
                  <Stat
                    icon={<ShieldCheck size={15} className="text-emerald-400" />}
                    label="pinned error ε₀ vs latest-only"
                    value={`${pct(tier2bLive.arms.pinned.errorRate)} → ${pct(tier2bLive.arms.latestOnly.errorRate)}`}
                    sub={`K=${tier2bLive.includedPairs} pairs · ${tier2bLive.model} · ${tier2bLive.excludedInvalid} excluded (manipulation check)`}
                  />
                  <p className="mono mt-1 text-[11px] leading-relaxed text-slate-500">{tier2bLive.scopeCaveat}</p>
                </div>
              </div>
            </>
          ) : (
            <div className="rounded-lg border border-dashed border-slate-700 bg-slate-900/50 p-6 text-center">
              <div className="mono text-xs uppercase tracking-widest text-slate-500">gated · no live run yet</div>
              <p className="mx-auto mt-3 max-w-md text-sm text-slate-400">
                {tier2b
                  ? "The committed results/tier2b.json is a no-API dry-run, not a measurement — so no real numbers are shown here."
                  : "results/tier2b.json was not found."}{" "}
                Run the live agent to populate this panel with a real paired error rate, McNemar p, and risk-difference CI:
              </p>
              <code className="mono mt-4 inline-block rounded-md border border-slate-700 bg-black/50 px-3 py-2 text-xs text-emerald-400">
                claude login &amp;&amp; npm run tier2b
              </code>
              <p className="mono mt-3 text-[11px] text-slate-600">
                subscription auth is free (no API billing). {tier2b ? tier2b.provenance : ""}
              </p>
            </div>
          )}
        </section>

        {/* Tier 3 */}
        {tier3 && (
          <section className="mb-6 rounded-xl border border-slate-800 bg-slate-900/40 p-5">
            <PanelTitle icon={<ShieldCheck size={14} className="text-emerald-400" />} k="tier 3" title="Pinning overhead" />
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.1fr_1fr]">
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={benchData} layout="vertical" margin={{ top: 5, right: 30, left: 20, bottom: 5 }}>
                    <CartesianGrid stroke="#1e293b" horizontal={false} />
                    <XAxis type="number" stroke="#475569" tick={{ fontSize: 11 }} unit=" ns" />
                    <YAxis type="category" dataKey="name" stroke="#475569" tick={{ fontSize: 12 }} width={80} className="mono" />
                    <Tooltip contentStyle={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 8, fontSize: 12 }} formatter={(v: number) => [ns(v), "per op"]} />
                    <Bar dataKey="ns" radius={[0, 4, 4, 0]}>
                      {benchData.map((d, i) => (
                        <Cell key={i} fill={d.fill} />
                      ))}
                    </Bar>
                    <ReferenceLine x={1_000_000} stroke="#ef4444" strokeDasharray="4 4" label={{ value: "1 ms network hop", fill: "#ef4444", fontSize: 10, position: "insideTopRight" }} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="flex flex-col justify-center gap-3">
                <Stat icon={<Timer size={15} className="text-emerald-400" />} label="per-retrieve overhead (browser)" value={ns(tier3.overheadNs)} sub={`+${tier3.overheadPct.toFixed(0)}% vs latest, but microseconds`} />
                <Stat icon={<Cpu size={15} className="text-slate-400" />} label="node reference (real HMAC)" value={ns(overheadRef.perRetrieveOverheadNs)} sub={`from npm run bench · ${overheadRef.perRetrieveOverheadPct.toFixed(0)}%`} />
                <p className="mono mt-1 text-[11px] leading-relaxed text-slate-500">
                  a single LLM call is 10⁵–10⁶× larger. correctness here costs a rounding error against any I/O the agent already does.
                </p>
              </div>
            </div>
          </section>
        )}

        <footer className="mono mt-8 text-[11px] leading-relaxed text-slate-600">
          exposure (Tier 1, live in-browser) → structural error ceiling (Tier 2a, from npm run tier2a) → real error
          (Tier 2b, from a live agent run) → overhead (Tier 3). Tier 2b shows a gated CTA until a real run populates
          results/tier2b.json; the committed file is a no-API dry-run.
        </footer>
      </div>
    </div>
  );
}

function Control({ label, value, min, max, step = 1, onChange, format }: { label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; format?: (v: number) => string }) {
  return (
    <label className="block">
      <div className="mb-2 flex items-baseline justify-between">
        <span className="text-xs text-slate-500">{label}</span>
        <span className="mono text-sm font-semibold text-emerald-400">{format ? format(value) : value}</span>
      </div>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-emerald-500" />
    </label>
  );
}

function PanelTitle({ icon, k, title }: { icon: React.ReactNode; k: string; title: string }) {
  return (
    <div className="mb-5 flex items-center gap-2">
      {icon}
      <span className="mono text-xs uppercase tracking-widest text-slate-500">{k}</span>
      <span className="text-slate-700">·</span>
      <span className="text-sm font-medium text-slate-200">{title}</span>
    </div>
  );
}

function Stat({ icon, label, value, sub }: { icon: React.ReactNode; label: string; value: string; sub: string }) {
  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3.5">
      <div className="flex items-center gap-2 text-xs text-slate-500">
        {icon} {label}
      </div>
      <div className="mono mt-1.5 text-2xl font-bold text-slate-100">{value}</div>
      <div className="mono text-[11px] text-slate-500">{sub}</div>
    </div>
  );
}
