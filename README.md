# Context Manager — snapshot-isolated context serving

Reference implementation and **evidence** for a single claim:

> In a multi-agent system, serving *latest* instead of a pinned view lets a single
> task read `v1` at one step and `v2` at another — a silent correctness bug. Freezing
> a consistent cut per task (snapshot isolation) fixes it at negligible cost.

Everything here is runnable and verified. The repo backs a technical write-up, so it is
organised around *bug → fix → numbers*.

## Evidence — bug → fix → numbers

The whole case, in order. Each step is runnable from a clean clone and writes its numbers to
`results/`.

```mermaid
flowchart LR
  bug["① bug<br/>negative-control.test.ts"] --> fix["② fix<br/>core.ts · drift.test.ts"]
  fix --> t1["③ exposure — Tier 1<br/>~81% at 10/hr"]
  t1 --> t2a["④ structural ceiling — Tier 2a<br/>pinned 0% · latest ≈ exposure"]
  t2a --> t2b["⑤ real error — Tier 2b<br/>20/20 vs 0/20 · McNemar p≈2e-6"]
  t2b --> t3["⑥ overhead — Tier 3<br/>~6 µs / retrieve"]
```

| # | Step | What it shows | Run | Artifact |
|---|------|---------------|-----|----------|
| ① | **Bug** (negative control) | latest-only lets one task read v1 then v2 mid-run | `npm test` | [test/negative-control.test.ts](test/negative-control.test.ts) |
| ② | **Fix** (pinning) | a per-task snapshot holds the task to one consistent cut; the audit proves it | `npm test` | [src/core.ts](src/core.ts), [test/drift.test.ts](test/drift.test.ts) |
| ③ | **Exposure** (Tier 1) | how *often* a task is at risk — ~81% at ~10 republishes/hr | `npm run sim` | [src/sim/](src/sim/) → `results/incidence.json` |
| ④ | **Structural ceiling** (Tier 2a) | *if the consumer is faithful*, how often exposure becomes error — pinned **0%**, latest-only ≈ exposure (no LLM) | `npm run tier2a` | [src/tier2/](src/tier2/) → `results/tier2a.json` |
| ⑤ | **Real error** (Tier 2b) | measured paired error on a live Claude agent (`claude-opus-4-8`, K=20) — latest-only 20/20 wrong vs pinned 0/20, McNemar p≈2×10⁻⁶ | `npm run tier2b` | [src/tier2/](src/tier2/) → `results/tier2b.json` |
| ⑥ | **Overhead** (Tier 3) | what the fix *costs* per call — ~6 µs, a rounding error against any I/O | `npm run bench` | [src/bench/](src/bench/) → `results/overhead.json` |

Read the whole thing in the browser with `npm run web` (all four tiers, side by side).

**Two honest notes that hold throughout.** (1) The committed `results/tier2b.json` is a **live
measurement** (`isLiveMeasurement: true`, `claude-opus-4-8`, K=20) — regenerate it with your own
`npm run tier2b`; every other tier regenerates offline. The Tier 2b numbers are specific to **this
task and model**, not a universal drift rate. (2) The pattern is a **composition of known
primitives** — snapshot isolation, OAuth-scoped identity, content-addressed manifests. The
contribution is the composition and the reproducible audit, not the primitives.

## What's inside

| Part | Path | What it proves |
|------|------|----------------|
| Core (pinning / identity / audit) | `src/core.ts`, `src/memory.ts` | the mechanism |
| Anti-pattern baseline | `src/naive.ts` | the bug, on purpose |
| Pinning suite | `test/drift.test.ts` | pinning works (7 tests) |
| Negative control | `test/negative-control.test.ts` | the bug reproduces without pinning (2 tests) |
| **Tier 1** — drift exposure | `src/sim/` | how *often* a task is at risk (Monte Carlo) |
| **Tier 2a** — structural ceiling | `src/tier2/`, `test/tier2a.test.ts` | if the consumer is faithful, how often exposure → error (no LLM) |
| **Tier 2b** — real error | `src/tier2/`, `test/tier2b.test.ts` | measured paired error on a live Claude agent — 20/20 vs 0/20, McNemar p≈2×10⁻⁶ |
| **Tier 3** — overhead | `src/bench/` | what the fix *costs* per call (real crypto) |
| Web observatory | `web/` | interactive launch → run → output UI, all four tiers |
| ADR-0001 / ADR-0002 | `docs/` | the decision + alternatives; the experiment methodology |
| MCP facade (reference) | `src/context-facade.ts` | how the core wires to an MCP server |

## The numbers (real, reproducible)

**Tier 1 — drift exposure** (scope = 5 artifacts, task = 120 s; Monte Carlo K=200k, tracks
the closed form within 0.1%):

| republishes / hr | P(≥1 drift during task) |
|---|---|
| 1 | 15.5% |
| 5 | 56.7% |
| 10 | **81.1%** |
| 20 | 96.4% |

Headline: in a busy repo (~10 republishes/hr across a 5-artifact scope), **~81% of
2-minute agent tasks are exposed to drift** under latest-only.

**Tier 3 — pinning overhead** (real `node:crypto` HMAC + sha256): pinned retrieve ≈ 8.3 µs,
latest-only ≈ 2.3 µs, `open_context_session` ≈ 20 µs once per task. Per-retrieve overhead
≈ **6 µs** — large in relative terms (the baseline is microseconds) but ~0.6% of a *single*
1 ms network hop, and an LLM call is 10⁵–10⁶× larger. Microbenchmark; absolute figures vary
by machine, the order of magnitude does not.

## Layout

```
src/core.ts, memory.ts, naive.ts    the mechanism + baseline
src/sim/incidence.ts, cli.ts        Tier 1 (exposure)
src/tier2/*.ts                       Tier 2 harness (2a ceiling + 2b live-agent A/B, stats, auth)
src/bench/overhead.ts, cli.ts        Tier 3 (overhead)
src/context-facade.ts               MCP facade reference (needs the MCP SDK to run)
test/*.test.ts                       the test suite
results/*.json                       generated Tier 1 / 2a / 2b / 3 numbers (2b is a live measurement; regen with npm run tier2b)
docs/ADR-0001-*.md, ADR-0002-*.md    decision record + experiment methodology
web/                                 Vite + React + Tailwind observatory
```

---

## Run it on Windows with VS Code

### Prerequisites
1. **Node.js LTS (v20+)** for Windows — https://nodejs.org
2. **VS Code** — https://code.visualstudio.com
3. *(Recommended)* the **Vitest** VS Code extension for an inline Test Explorer.

### Backend: core, tests, and the two measurements
Open the folder in VS Code, then in the integrated terminal (`` Ctrl+` ``):

```powershell
npm install         # deps: the Agent SDK (Tier 2b) + dev deps (vitest, tsx, typescript)
npm test            # the full suite → all pass
npm run sim         # Tier 1 → prints the exposure table, writes results/incidence.json
npm run tier2a      # Tier 2a → prints the structural-ceiling table, writes results/tier2a.json
npm run bench       # Tier 3 → prints the overhead, writes results/overhead.json
npm run typecheck   # optional
```

`npm run tier2b` is the one **billable** step (a live Claude agent) and needs credentials — it has its
own section below.

### The web observatory
```powershell
npm run web:install   # installs web/ deps (react, recharts, tailwind…)
npm run web           # starts Vite; open the printed http://localhost:5173
```
Move the sliders, hit **run simulation**: it runs Tier 1 live in the browser and a Tier 3
micro-benchmark, streaming an execution log and rendering the exposure curve and the
overhead bars. The Node reference numbers (from `npm run bench`) are shown alongside. The page lays
the tiers out end to end — **exposure (Tier 1) → structural error ceiling (Tier 2a) → real error
(Tier 2b) → overhead (Tier 3)**:

- **Tier 2a** renders the structural-error curve on the same axes as the exposure curve (from
  `results/tier2a.json`), showing that the ceiling tracks exposure while the pinned arm sits at 0.
- **Tier 2b** shows the pinned-vs-latest error bars with the risk difference, its 95% CI, and the
  McNemar p (from `results/tier2b.json`) — the committed file is a **live measurement**
  (`isLiveMeasurement: true`), so the real bars render. If the file is instead a dry-run
  (`isLiveMeasurement: false`) or missing entirely, the panel degrades to a **gated CTA**
  (`claude login && npm run tier2b`) rather than presenting synthetic numbers or breaking the build.

### Windows gotcha — PowerShell script policy
If `npm install` fails with *"running scripts is disabled on this system"*, either use the
cmd shim (`npm.cmd install`), switch the VS Code terminal profile to **Command Prompt**, or
run once:
```powershell
Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned
```

---

## Honest caveats

- **Tier 1 is exposure, not error.** It measures how often a task is *at risk* of drift,
  not how often the risk turns into a wrong answer. That is **Tier 2** (built below): 2a bounds it
  structurally, 2b measures it on a live agent.
- **Tier 3 is a microbenchmark.** Absolute nanoseconds vary by machine and runtime; the
  browser figure uses a synchronous hash, the Node figure uses real HMAC. Both land in
  microseconds. Production JWT verification (RSA/EdDSA) would add more, still µs-scale.
- The pattern is a **composition** of known primitives (snapshot isolation, OAuth-scoped
  identity, MCP tool versioning per SEP-1575). The contribution is the composition and the
  reproducible audit, not the primitives.

## Tier 2 — from exposure to error

Tier 1 measures *exposure*; Tier 2 turns it into an *error* number, in two deliberately staged
parts:

- **Tier 2a — structural ceiling (no LLM).** A deterministic "faithful consumer" that *must*
  produce a wrong answer when its inputs mix versions. Cheap and in-repo; it yields a
  model-conditional *upper bound* — "if the consumer is faithful, how often does exposure become
  error?" — not the real rate.
- **Tier 2b — real error rate (Agent SDK).** A real LLM on a task whose correct answer is
  derivable only from a coherent (single-version) cut, run A/B (pinned vs latest-only + injected
  drift) and reported as a paired risk difference. This is the number that survives scrutiny.

Both parts share one building block, the **`Scenario`** (`src/tier2/scenario.ts`):
`{ artifacts: {id, v1, v2}[], scope, task, checkAnswer(output), groundTruth }`. A scenario seeds
the existing `InMemoryArtifactStore` at v1; `generateDriftSchedule` — reusing the Tier 1 Poisson
model — decides *when* each artifact's v2 lands during the task window; `checkAnswer` is an exact,
deterministic verdict (regex / numeric / set membership), **never an LLM judge**. Tier 2a and the
Tier 2b harness are built (below).

### Tier 2a — structural error ceiling (`npm run tier2a`)

A deterministic "faithful consumer" reads five in-scope counters and sums them; the answer is
correct only if every counter is read at the same version. It runs on the **real serving layers**:
the pinned arm via `ContextManagerCore` (frozen manifest), the latest-only arm via
`LatestOnlyContextManager`. Drift lands mid-task; the consumer combines at task end. Because every
`v2 > v1`, *any* version mix flips the sum, so the latest-only error tracks the Tier 1 exposure
curve exactly (scope = 5, task = 120 s, K = 20 000 trials/arm):

| republishes / hr | pinned error | latest-only error | Tier 1 exposure |
|---|---|---|---|
| 0.5 | **0.0%** | 7.8% | 8.0% |
| 1 | **0.0%** | 15.2% | 15.4% |
| 2 | **0.0%** | 28.2% | 28.3% |
| 5 | **0.0%** | 56.4% | 56.5% |
| 10 | **0.0%** | 80.8% | 81.1% |
| 20 | **0.0%** | 96.1% | 96.4% |

The pinned arm is **0% by construction** — if it ever errs, the harness (not the model) is broken,
and a test asserts it. **This is a *model-conditional ceiling* — an upper bound assuming a faithful
consumer — not a measured error rate.** The real rate, on a real LLM, is Tier 2b.

### Tier 2b — real error rate on a live agent (`npm run tier2b`)

A real Claude agent (via `@anthropic-ai/claude-agent-sdk`) runs a task whose correct answer needs
a **coherent** cut: it retrieves `doc:rate` and `doc:balance` and multiplies them. The four
version combinations are all distinct — `v1×v1 = 36` (the pinned truth), `v1×v2 = 60`, `v2×v1 = 84`,
`v2×v2 = 140` — so *any* drift flips the answer; a cosmetic v2 can't produce a false null. The same
task, prompt, and drift schedule run against both serving arms (pinned core vs
`LatestOnlyContextManager`); v2 lands right after each artifact's first read, so a re-verifying agent
sees the drift under latest-only while pinning holds. `npm run tier2b` runs **K paired trials**
(default 20) and reports the **paired risk difference** (latest-only − pinned error) with a McNemar
exact test. A **manipulation check** reads the audit log and *excludes* any latest-only trial where
the agent never retrieved a v2 (otherwise a null is uninterpretable). Every request/response is
streamed to `logs/tier2b/`.

The headline is the **risk difference**, and the pinned arm's own error ε₀ is reported next to it —
the story is the *delta*, not the absolute latest-only rate. `results/tier2b.json` carries the full
2×2 table, discordant counts, McNemar p, risk difference + 95% CI, per-arm Wilson CIs, K, model,
date, a what-if sensitivity grid, and a scope caveat.

**Live result** (`isLiveMeasurement: true`, `claude-opus-4-8` via the Agent SDK, subscription auth,
K = 20 paired trials, 0 excluded by the manipulation check — the agent re-read and observed v2 in
every latest-only trial; pinned invariant intact):

| Arm | Wrong / N | Error rate | 95% CI (Wilson) |
|---|---|---|---|
| Pinned (ε₀) | 0 / 20 | **0%** | [0%, 16.1%] |
| Latest-only | 20 / 20 | **100%** | [83.9%, 100%] |

Discordant pairs b = 20, c = 0 → **McNemar exact two-sided p ≈ 1.9×10⁻⁶**. Run cost ≈ $5.71,
mean latency ≈ 8.7 s/trial.

> **⚠ Read this as complete separation, not infinite precision.** Every latest-only trial failed
> and every pinned trial passed, so the paired risk difference degenerates to 100% with a Wald
> CI of [100%, 100%] and SE 0 — that is a small-sample artifact of perfect separation, **not** a
> claim of zero uncertainty. The defensible statement is *"20/20 vs 0/20 on this task, McNemar
> exact p ≈ 2×10⁻⁶"* alongside the per-arm Wilson CIs above. The clean separation is partly **by
> design**: the task instructs the agent to re-retrieve before computing, which guarantees it
> observes the drift (hence 0 exclusions) — so this is the error rate **on a re-verification task
> with this model**, not a universal drift error rate. K = 20 is small; the direction is
> unambiguous, but a larger K would sharpen the estimate. Regenerate with `npm run tier2b`.

**Auth & billing.** The harness authenticates by mode, selected by `AUTH_MODE`:

| `AUTH_MODE` | Credentials used | Billing |
|---|---|---|
| `subscription` *(default)* | your Claude subscription — same as `claude login` / Claude Code | none (covered by your plan) |
| `api-key` | `ANTHROPIC_API_KEY` from the environment | API usage billed |

In `subscription` mode any `ANTHROPIC_API_KEY` in the environment is **ignored**, and if subscription
auth fails the harness **stops and asks** — it never silently falls back to API billing. The active
mode is logged at startup. Set up credentials once:

```powershell
# subscription (default): log in once, like Claude Code
claude login            # or: $env:CLAUDE_CODE_OAUTH_TOKEN = "<token from `claude setup-token`>"
$env:TIER2B_TRIALS = "20"   # optional; K paired trials (default 20)
npm run tier2b

# api-key (bills the API):
$env:AUTH_MODE = "api-key"; $env:ANTHROPIC_API_KEY = "sk-ant-..."
npm run tier2b

# pipeline dry-run, NO API / NO auth (regenerates the labeled synthetic results file):
$env:TIER2B_FAKE = "1"; npm run tier2b
```

Never commit credentials — see `.env.example` for the variables (the harness reads them from the
environment, not from a file). **Estimated cost per run:** each trial runs both arms (a short task
on `claude-opus-4-8`), so a K=20 run is roughly a couple of dollars in `api-key` mode — each arm is
capped by `maxBudgetUsd` and `maxTurns`. In subscription mode there is no per-run charge. Start with
`TIER2B_TRIALS=5` to sanity-check before a full run.

*Determinism caveat:* the Agent SDK exposes no `temperature` knob, so reproducibility comes from a
fixed prompt, the pinned `claude-opus-4-8`, and a `maxTurns` cap — not `temperature: 0`.

## License

MIT — see [LICENSE](LICENSE).
