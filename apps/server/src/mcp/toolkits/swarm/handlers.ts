import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { swarmTitle, type SwarmError, type SwarmId } from "@t3tools/contracts/swarm";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import { claimDetailForAgent, claimForAgent } from "../../../swarms/swarmBoardSummary.ts";
import * as Swarms from "../../../swarms/SwarmService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { type Caller, newCommandId, readCaller, resolveProjectId } from "../../threadAccess.ts";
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

/** The board claims `swarm_read` returns with the newest posts: the most recently changed. */
const SWARM_READ_BOARD_CLAIMS = 20;

/** A thread reaches the swarms of its own project, as it does that project's assessments. */
const assertCallerProject = (context: Caller, projectId: ProjectId) =>
  context.caller !== undefined && context.caller.projectId !== projectId
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Use a swarm from this thread's project.",
        }),
      )
    : Effect.void;

const swarmOfCaller = Effect.fn("mcp.swarmOfCaller")(function* (swarmId: SwarmId) {
  const context = yield* readCaller();
  const swarms = yield* Swarms.SwarmService;
  const swarm = yield* swarms.get({ swarmId }).pipe(Effect.mapError(failure));
  yield* assertCallerProject(context, swarm.projectId);
  return { context, swarms, swarm };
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
  swarm_board_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { threadId, swarms } = yield* member;
      return yield* swarms.boardRead(threadId, input).pipe(Effect.mapError(failure));
    }),
  ),
  swarm_board_write: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { threadId, swarms } = yield* member;
      return yield* swarms.boardWrite(threadId, input).pipe(Effect.mapError(failure));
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
        const projectId = yield* resolveProjectId(context, input.projectId);
        yield* assertCallerProject(context, projectId);
        const swarm = yield* (yield* Swarms.SwarmService)
          .start({
            commandId: yield* newCommandId(),
            projectId,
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
  // Unlike `forum_read`, this moves no member's read cursor.
  swarm_read: McpToolAccess.reads(({ swarmId, projectId, before, limit, claim }) =>
    Effect.gen(function* () {
      if (swarmId === undefined) {
        const context = yield* readCaller();
        const listed = yield* resolveProjectId(context, projectId);
        yield* assertCallerProject(context, listed);
        const { swarms } = yield* (yield* Swarms.SwarmService)
          .list({ projectId: listed })
          .pipe(Effect.mapError(failure));
        return {
          swarms: swarms.map((each) => ({
            swarmId: each.id,
            title: swarmTitle(each.goal),
            status: each.status,
            memberCount: each.memberCount,
            postCount: each.postCount,
          })),
        };
      }
      const { context, swarms, swarm } = yield* swarmOfCaller(swarmId);
      if (claim !== undefined)
        return {
          claim: claimDetailForAgent(
            yield* swarms.boardClaim({ swarmId, claim }).pipe(Effect.mapError(failure)),
          ),
        };
      const page = yield* swarms
        .forumPageForAgent({ swarmId, before, limit: limit ?? 50 })
        .pipe(Effect.mapError(failure));
      const board =
        before === undefined
          ? yield* swarms
              .board({ swarmId, limit: SWARM_READ_BOARD_CLAIMS })
              .pipe(Effect.mapError(failure))
          : undefined;
      return {
        goal: swarm.goal,
        status: swarm.status,
        roster: swarm.members.map((each) => ({
          handle: each.handle,
          threadId: each.threadId,
          link: McpInvocationContext.threadLinkFor(
            context.scope,
            each.threadId,
            `${each.handle} · swarm`,
          ),
          model: each.modelSelection.model,
          state: each.state,
          ...(each.root === undefined ? {} : { root: each.root }),
        })),
        posts: page.posts,
        hasMore: page.hasMore,
        ...(board === undefined
          ? {}
          : { board: { counts: board.counts, claims: board.claims.map(claimForAgent) } }),
      };
    }),
  ),
  // Stop and resume act in every member's thread, so each must be within the caller's modes.
  // Delete follows them: it removes the forum those threads work from.
  swarm_control: McpToolAccess.writesThreads(
    ({ swarmId }) =>
      swarmOfCaller(swarmId).pipe(
        Effect.map(({ swarm }) => swarm.members.map((each) => each.threadId)),
      ),
    ({ swarmId, action }) =>
      Effect.gen(function* () {
        const swarms = yield* Swarms.SwarmService;
        if (action === "delete") {
          yield* swarms.delete({ swarmId }).pipe(Effect.mapError(failure));
          return { swarmId, status: "deleted" as const };
        }
        const swarm = yield* (
          action === "stop"
            ? swarms.stop({ swarmId })
            : swarms.resume({ swarmId, createdBy: "agent", creationSource: "mcp" })
        ).pipe(Effect.mapError(failure));
        return { swarmId, status: swarm.status };
      }),
    // As for `swarm_start`: a linked caller's link does not reach this environment's swarms.
    { linkedCallers: { refused: "control a swarm here" } },
  ),
});
