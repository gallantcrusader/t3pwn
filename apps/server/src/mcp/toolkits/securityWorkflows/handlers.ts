import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SecurityWorkflows from "../../../securityWorkflows/SecurityWorkflowService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { newCommandId, readCaller, resolveProjectId } from "../../threadAccess.ts";
import { SecurityWorkflowToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(SecurityWorkflowToolkit, {
  list_security_workflows: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      yield* readCaller();
      return yield* (yield* SecurityWorkflows.SecurityWorkflowService).listTemplates;
    }),
  ),
  run_security_workflow: McpToolAccess.startsThreads(
    () => ({}),
    (input, modes) =>
      Effect.gen(function* () {
        const context = yield* readCaller();
        const modelSelection = input.modelSelection ?? context.caller?.modelSelection;
        if (modelSelection === undefined)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message:
              "Pass modelSelection: this MCP client is not running inside a T3 thread. orchestrator_capabilities lists providers and models.",
          });
        const service = yield* SecurityWorkflows.SecurityWorkflowService;
        const result = yield* service
          .start({
            templateId: input.templateId,
            revision: input.revision,
            inputs: input.inputs,
            projectId: yield* resolveProjectId(context, input.projectId),
            commandId: yield* newCommandId(),
            modelSelection,
            runtimeMode: modes.runtimeMode,
            interactionMode: modes.interactionMode,
            workspaceStrategy: input.workspaceStrategy ?? { type: "root" },
            ...(modes.linkOrigin === undefined ? {} : { linkOrigin: modes.linkOrigin }),
            ...(context.caller === undefined
              ? {}
              : { initialMessage: { senderThreadId: context.caller.id } }),
            createdBy: "agent",
            creationSource: "mcp",
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new OrchestratorMcpFailure({
                  code:
                    cause.reason === "launch-failed" ? "orchestration_error" : "invalid_request",
                  message: cause.message,
                }),
            ),
          );
        const scope = yield* McpInvocationContext.McpInvocationContext;
        return {
          threadId: result.threadId,
          link: McpInvocationContext.threadLinkFor(
            scope,
            result.threadId,
            result.projection.thread.title,
          ),
        };
      }),
    "stamped",
  ),
});
