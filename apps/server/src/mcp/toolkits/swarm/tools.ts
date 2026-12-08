import {
  ModelSelection,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  OrchestratorMcpFailure,
  PositiveInt,
  ProjectId,
  ProviderInteractionMode,
  RuntimeMode,
  SWARM_MAX_MEMBERS,
  SwarmForumPostInput,
  SwarmForumReadInput,
  SwarmForumReadResult,
  SwarmHandle,
  SwarmId,
  SwarmStartInput,
  ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Swarms from "../../../swarms/SwarmService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    Swarms.SwarmService,
    ThreadManagement.ThreadManagementService,
    McpInvocationContext.McpInvocationContext,
    SecureRandom.SecureRandom,
  ],
};

export const SwarmToolkit = Toolkit.make(
  Tool.make("forum_read", {
    ...shared,
    description:
      "Read your swarm's forum: numbered posts from your teammates and from the user (`from: \"user\"`), oldest first, with the roster and each agent's state. Omit `after` to get what you have not read; pass `nextAfter` back while `hasMore`. Only for a thread in a swarm.",
    parameters: SwarmForumReadInput,
    success: SwarmForumReadResult,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("forum_post", {
    ...shared,
    description:
      "Post to your swarm's forum as your handle: a claim, a question, a result with evidence. The user reads it and answers there. `replyTo` a post number to answer it. Replying to a post or writing `@handle` starts that teammate's next turn; other posts wake nobody. Markdown, at most 8 KiB.",
    parameters: SwarmForumPostInput,
    success: Schema.Struct({ number: PositiveInt }),
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("swarm_start", {
    ...shared,
    description:
      "Start a swarm: several agents, each a new thread, working on one `goal` and coordinating through a shared forum. Use it only when the user asks for a swarm; for one helper use `delegate_task`. Each member gets the goal, the roster and the forum protocol as its first message, and a new worktree unless `workspaceStrategy` says otherwise. You are not a member: follow it with `t3_thread_read` on a member's `threadId`. Mention members with their `link`.",
    parameters: Schema.Struct({
      goal: SwarmStartInput.fields.goal.annotate({
        description: "What the swarm should achieve, self-contained: members see nothing else.",
      }),
      members: Schema.Array(
        Schema.Struct({
          modelSelection: Schema.optional(ModelSelection),
          handle: Schema.optional(SwarmHandle),
        }),
      )
        .check(Schema.isMinLength(1), Schema.isMaxLength(SWARM_MAX_MEMBERS))
        .annotate({
          description:
            "One entry per agent, 1 to 8. Omit `modelSelection` to use yours and `handle` for ada, bo, cy, …; `orchestrator_capabilities` lists providers and models.",
        }),
      projectId: Schema.optional(ProjectId),
      runtimeMode: Schema.optional(RuntimeMode),
      interactionMode: Schema.optional(ProviderInteractionMode),
      workspaceStrategy: Schema.optional(
        OrchestrationV2ThreadLaunchWorkspaceStrategy.annotate({
          description: "Default: a new worktree each, from HEAD. See `t3_thread_launch`.",
        }),
      ),
    }),
    success: Schema.Struct({
      swarmId: SwarmId,
      members: Schema.Array(
        Schema.Struct({ handle: SwarmHandle, threadId: ThreadId, link: Schema.String }),
      ),
    }),
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, true)
    .annotate(Tool.OpenWorld, true),
);
