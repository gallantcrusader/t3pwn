import { OrchestratorMcpFailure, type SwarmError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Swarms from "../../../swarms/SwarmService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { newCommandId, readCaller, resolveProjectId } from "../../threadAccess.ts";
import { SwarmToolkit } from "./tools.ts";

const failure = (error: SwarmError) =>
  new OrchestratorMcpFailure({
    code:
      error.reason === "storage" || error.reason === "launch-failed"
        ? "orchestration_error"
        : error.reason === "provider-unavailable"
          ? "provider_unavailable"
          : "invalid_request",
    message: error.message,
  });

// Reading the forum is open to plan-mode members, but only to a thread credential that may
// reach other threads: a post wakes them.
const member = Effect.gen(function* () {
  const { caller } = yield* readCaller();
  if (caller === undefined)
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "This thread is not in a swarm.",
    });
  return { threadId: caller.id, swarms: yield* Swarms.SwarmService };
});

export const layer = McpToolAccess.toLayer(SwarmToolkit, {
  // Moves only the caller's own read cursor.
  forum_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { threadId, swarms } = yield* member;
      return yield* swarms.read(threadId, input).pipe(Effect.mapError(failure));
    }),
  ),
  forum_post: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { threadId, swarms } = yield* member;
      return yield* swarms.post(threadId, input).pipe(Effect.mapError(failure));
    }),
  ),
  swarm_start: McpToolAccess.startsThreads(
    (input) => input,
    (input, modes) =>
      Effect.gen(function* () {
        const context = yield* readCaller();
        const inherited = context.caller?.modelSelection;
        const members = input.members.map((each) => ({
          ...(each.handle === undefined ? {} : { handle: each.handle }),
          modelSelection: each.modelSelection ?? inherited,
        }));
        if (!members.every((each) => each.modelSelection !== undefined))
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message:
              "Pass modelSelection for every member: this MCP client is not running inside a T3 thread. orchestrator_capabilities lists providers and models.",
          });
        const swarm = yield* (yield* Swarms.SwarmService)
          .start({
            commandId: yield* newCommandId(),
            projectId: yield* resolveProjectId(context, input.projectId),
            goal: input.goal,
            members: members.map((each) => ({ ...each, modelSelection: each.modelSelection! })),
            runtimeMode: modes.runtimeMode,
            interactionMode: modes.interactionMode,
            ...(input.workspaceStrategy === undefined
              ? {}
              : { workspaceStrategy: input.workspaceStrategy }),
            ...(context.caller === undefined ? {} : { senderThreadId: context.caller.id }),
            createdBy: "agent",
            creationSource: "mcp",
          })
          .pipe(Effect.mapError(failure));
        return {
          swarmId: swarm.id,
          members: swarm.members.map((each) => ({
            handle: each.handle,
            threadId: each.threadId,
            link: McpInvocationContext.threadLinkFor(
              context.scope,
              each.threadId,
              `${each.handle} · swarm`,
            ),
          })),
        };
      }),
    // A swarm lives in one environment; a linked caller's threads would not carry its link.
    { refused: "start a swarm here" },
  ),
});
