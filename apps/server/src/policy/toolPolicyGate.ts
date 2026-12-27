import { type AssessmentId } from "@t3tools/contracts/assessment";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ToolPolicyDecision } from "@t3tools/contracts/toolPolicy";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { ToolPolicyService } from "./ToolPolicyService.ts";

/** Shown to the agent so it pivots instead of retrying or treating it as the target's defense. */
export const toolPolicyDenialMessage = (decision: Pick<ToolPolicyDecision, "note">) =>
  `Blocked by this environment's tool policy (platform governance, not a target defense)${
    decision.note === "" ? "" : `: ${decision.note}`
  }. Do not retry this call; choose another approach or ask the user.`;

export interface ToolPolicyGateInput {
  readonly toolName: string;
  readonly toolInput: unknown;
  readonly assessmentId?: AssessmentId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly threadId?: ThreadId | undefined;
  /** Skip evaluation for threads outside every assessment. */
  readonly assessmentsOnly?: boolean;
}

/**
 * Evaluates one call, waiting on any approval. Fails open with a warning when the policy cannot
 * be read; only an explicit deny or a refused approval blocks. `undefined` when no service runs.
 */
export const gateToolCall = Effect.fn("ToolPolicy.gateToolCall")(function* (
  input: ToolPolicyGateInput,
) {
  const service = yield* Effect.serviceOption(ToolPolicyService);
  if (Option.isNone(service)) return undefined;
  const policy = service.value;
  return yield* Effect.gen(function* () {
    const context = yield* policy.resolveContext({
      ...(input.assessmentId === undefined ? {} : { assessmentId: input.assessmentId }),
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
    });
    if (input.assessmentsOnly === true && context.assessmentId === null) return undefined;
    return yield* policy.evaluate({
      toolName: input.toolName,
      toolInput: input.toolInput,
      ...(context.assessmentId === null ? {} : { assessmentId: context.assessmentId }),
      ...(context.projectId === null ? {} : { projectId: context.projectId }),
      ...(context.threadId === null ? {} : { threadId: context.threadId }),
    });
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Tool policy is unavailable; allowing the call", {
        cause,
        toolName: input.toolName,
      }).pipe(Effect.as(undefined)),
    ),
  );
});

/**
 * Wraps an MCP handler that acts on one assessment: evaluates the call as `toolName` for the
 * calling thread, refuses a deny, and records how the allowed call ended.
 */
export const governed =
  <P, A, E, R>(
    toolName: string,
    assessmentIdOf: (params: P) => AssessmentId,
    handle: (params: P) => Effect.Effect<A, E, R>,
  ) =>
  (params: P) =>
    Effect.gen(function* () {
      const scope = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
      const threadId = Option.isSome(scope) ? scope.value.thread?.threadId : undefined;
      const decision = yield* gateToolCall({
        toolName,
        toolInput: params,
        assessmentId: assessmentIdOf(params),
        threadId,
      });
      if (decision?.action === "deny")
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: toolPolicyDenialMessage(decision),
        });
      const auditId = decision?.auditId;
      const policy = yield* Effect.serviceOption(ToolPolicyService);
      if (auditId === undefined || Option.isNone(policy)) return yield* handle(params);
      return yield* handle(params).pipe(
        Effect.onExit((exit) =>
          policy.value
            .completeAudit({
              id: auditId,
              ...(Exit.isSuccess(exit)
                ? { status: "completed" as const, output: exit.value }
                : { status: "failed" as const }),
            })
            .pipe(Effect.ignore),
        ),
      );
    });
