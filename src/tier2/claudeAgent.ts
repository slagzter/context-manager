// Tier 2b — the real agent, on @anthropic-ai/claude-agent-sdk.
//
// This is the ONLY billable component. It authenticates via `resolveAuth()` — which
// enforces the subscription-vs-api-key policy — by handing the SDK a controlled
// `env`. The agent is boxed in: its only tool is an in-process `retrieve` MCP tool
// wired to whichever serving arm the harness passed; `canUseTool` denies everything
// else (no bash, file, or network access). Every SDK message is streamed to the
// logger for audit/replay.
//
// Determinism note: the Agent SDK exposes no `temperature` (it wraps the Claude Code
// CLI). We get reproducibility from a fixed prompt, a pinned model, and a `maxTurns`
// cap instead — see the roadmap's "temperature: 0" item and the README caveat.

import { query, createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { Agent } from "./agent";
import { resolveAuth, SubscriptionAuthError } from "./auth";

export interface ClaudeAgentOptions {
  /** Pinned model id (determinism). */
  model: string;
  /** Fixed system prompt (determinism). */
  systemPrompt: string;
  /** Hard cap on agent turns. */
  maxTurns: number;
  /** Spend ceiling per run, in USD — a billing safety rail. */
  maxBudgetUsd: number;
}

const RETRIEVE_TOOL = "mcp__context__retrieve";

export function makeClaudeAgent(opts: ClaudeAgentOptions): Agent {
  return {
    name: "claude-agent-sdk",
    async run({ task, retrieve, logger }) {
      const auth = resolveAuth(); // env is pinned to the active mode; never logged

      const contextServer = createSdkMcpServer({
        name: "context",
        version: "0.1.0",
        tools: [
          tool(
            "retrieve",
            "Retrieve an in-scope artifact's current content by id from the Context Manager.",
            { artifactRef: z.string().describe("Artifact id to fetch, e.g. 'doc:rate'.") },
            async (args) => {
              try {
                const text = await retrieve(String(args.artifactRef));
                return { content: [{ type: "text" as const, text }] };
              } catch (e) {
                return {
                  content: [{ type: "text" as const, text: `ERROR: ${(e as Error).message}` }],
                  isError: true,
                };
              }
            },
          ),
        ],
      });

      const q = query({
        prompt: task,
        options: {
          model: opts.model,
          systemPrompt: opts.systemPrompt,
          env: auth.env, // AUTH ENFORCEMENT — subscription mode has no API key here
          mcpServers: { context: contextServer },
          allowedTools: [RETRIEVE_TOOL],
          settingSources: [], // ignore user/project settings — clean measurement
          maxTurns: opts.maxTurns,
          maxBudgetUsd: opts.maxBudgetUsd,
          canUseTool: async (toolName, input) =>
            toolName === RETRIEVE_TOOL
              ? { behavior: "allow", updatedInput: input }
              : { behavior: "deny", message: `tool '${toolName}' is not permitted in this harness` },
        },
      });

      const telemetry: { usd?: number; durationMs?: number; inputTokens?: number; outputTokens?: number } = {};
      let answer = "";
      for await (const message of q) {
        logger?.log(message); // every request/response streamed for audit + replay
        if (message.type === "result") {
          if (message.subtype === "success") {
            answer = message.result;
            telemetry.usd = message.total_cost_usd;
            telemetry.durationMs = message.duration_ms;
            telemetry.inputTokens = message.usage?.input_tokens;
            telemetry.outputTokens = message.usage?.output_tokens;
          } else {
            // Rule #6: in subscription mode we STOP — never fall back to api-key.
            if (auth.mode === "subscription") {
              throw new SubscriptionAuthError(
                `Tier 2b run ended with '${message.subtype}' under AUTH_MODE=subscription. ` +
                  "Not falling back to api-key. If this is an auth failure, run `claude login` " +
                  "(or set CLAUDE_CODE_OAUTH_TOKEN) and retry.",
              );
            }
            throw new Error(`Tier 2b run ended with '${message.subtype}'`);
          }
        }
      }
      return { answer, ...telemetry };
    },
  };
}
