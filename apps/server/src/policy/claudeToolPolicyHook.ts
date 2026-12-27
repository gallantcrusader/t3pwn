import type { HookCallback, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import type { ToolPolicyDecision } from "@t3tools/contracts/toolPolicy";
import * as Duration from "effect/Duration";
import * as Predicate from "effect/Predicate";

import { DEFAULT_APPROVAL_TIMEOUT } from "./ToolPolicyService.ts";
import { toolPolicyDenialMessage } from "./toolPolicyGate.ts";

/** Built-in Claude tools the policy evaluates. MCP tools are gated in their own handlers. */
export const CLAUDE_POLICY_CHECKED_TOOLS: ReadonlyArray<string> = [
  "Bash",
  "PowerShell",
  "WebFetch",
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
];

/** Claude's default hook timeout would cut an `ask` short, so it outlasts the approval wait. */
export const CLAUDE_POLICY_HOOK_TIMEOUT_SECONDS =
  Math.ceil(Duration.toSeconds(DEFAULT_APPROVAL_TIMEOUT)) + 60;

const claudePreToolUseDenial = (reason: string): HookJSONOutput => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: reason,
  },
});

const isPreToolUseDenial = (output: HookJSONOutput) =>
  Predicate.hasProperty(output, "hookSpecificOutput") &&
  Predicate.isObject(output.hookSpecificOutput) &&
  Predicate.hasProperty(output.hookSpecificOutput, "permissionDecision") &&
  output.hookSpecificOutput.permissionDecision === "deny";

/**
 * Refuses a call the tool policy denies, waiting on an approval for `ask`. An allow returns no
 * decision, so Claude's own permission mode still applies. A failed gate lets the call through.
 */
export const makeClaudeToolPolicyHook =
  (
    gate: (
      call: { readonly toolName: string; readonly toolInput: unknown },
      signal: AbortSignal,
    ) => Promise<Pick<ToolPolicyDecision, "action" | "note"> | undefined>,
  ): HookCallback =>
  async (hookInput, _toolUseId, { signal }) => {
    if (hookInput.hook_event_name !== "PreToolUse") return {};
    if (!CLAUDE_POLICY_CHECKED_TOOLS.includes(hookInput.tool_name)) return {};
    const decision = await gate(
      { toolName: hookInput.tool_name, toolInput: hookInput.tool_input },
      signal,
    ).catch(() => undefined);
    return decision?.action === "deny"
      ? claudePreToolUseDenial(toolPolicyDenialMessage(decision))
      : {};
  };

/** Runs `second` only when `first` lets the call through, so a refused call never asks anyone. */
export const chainPreToolUseHooks =
  (first: HookCallback, second: HookCallback): HookCallback =>
  async (hookInput, toolUseId, options) => {
    const result = await first(hookInput, toolUseId, options);
    return isPreToolUseDenial(result) ? result : second(hookInput, toolUseId, options);
  };
