// Tier 2b — credential & billing policy for the Agent-SDK harness.
//
// Hard rules enforced here (see README → "Tier 2b auth"):
//  1. Two modes via AUTH_MODE ∈ {"subscription","api-key"}; default "subscription".
//  2. Never read/write credentials to a file — everything comes from the runtime env.
//  5. In subscription mode, ANY ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN in the
//     environment is IGNORED (stripped from what the SDK/CLI sees) so a stray key
//     can never silently bill the API. The active mode is logged at startup.
//  6. If subscription auth fails, the harness STOPS and asks — it never falls back
//     to api-key billing. That guarantee is structural: this module offers no
//     fallback path, and SubscriptionAuthError is the signal to stop.
//
// The @anthropic-ai/claude-agent-sdk `query()` spawns the Claude Code CLI, which
// resolves credentials in this order: ANTHROPIC_API_KEY → ANTHROPIC_AUTH_TOKEN →
// CLAUDE_CODE_OAUTH_TOKEN / on-disk `claude login` profile. By controlling the
// `env` we hand the SDK, we pin exactly which of those it may use.

export type AuthMode = "subscription" | "api-key";

/** Thrown to force rule #6: subscription auth failed — stop, don't bill the API. */
export class SubscriptionAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SubscriptionAuthError";
  }
}

export interface ResolvedAuth {
  mode: AuthMode;
  /** The exact environment to hand the Agent SDK (`query({ options: { env } })`). */
  env: Record<string, string | undefined>;
}

type Env = Record<string, string | undefined>;

/** Parse & validate AUTH_MODE. Defaults to "subscription" when unset/empty. */
export function resolveAuthMode(env: Env = process.env): AuthMode {
  const raw = (env.AUTH_MODE ?? "").trim().toLowerCase();
  if (raw === "" || raw === "subscription") return "subscription";
  if (raw === "api-key") return "api-key";
  throw new Error(`invalid AUTH_MODE '${env.AUTH_MODE}': expected "subscription" or "api-key"`);
}

/**
 * Resolve the mode and the environment the SDK is allowed to see.
 * Never returns or logs the secret value itself.
 */
export function resolveAuth(env: Env = process.env): ResolvedAuth {
  const mode = resolveAuthMode(env);
  const out: Env = { ...env };

  if (mode === "api-key") {
    if (!out.ANTHROPIC_API_KEY || out.ANTHROPIC_API_KEY.trim() === "") {
      throw new Error("AUTH_MODE=api-key but ANTHROPIC_API_KEY is not set in the environment");
    }
    return { mode, env: out };
  }

  // subscription: strip every API-billing credential so it CANNOT be used (rule #5).
  // Leave CLAUDE_CODE_OAUTH_TOKEN and the on-disk `claude login` profile intact —
  // those are the subscription credentials we want.
  delete out.ANTHROPIC_API_KEY;
  delete out.ANTHROPIC_AUTH_TOKEN;
  return { mode, env: out };
}

/** Log which mode is active at startup (rule #5). Never logs the credential itself. */
export function logAuthMode(mode: AuthMode): void {
  if (mode === "subscription") {
    console.log(
      "[auth] AUTH_MODE=subscription — using your Claude subscription (same as `claude login`); " +
        "ANTHROPIC_API_KEY is ignored. No API billing.",
    );
  } else {
    console.log("[auth] AUTH_MODE=api-key — using ANTHROPIC_API_KEY (API billing is incurred).");
  }
}
