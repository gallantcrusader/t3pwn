import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { NonNegativeInt, PositiveInt, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2ThreadLaunchWorkspaceStrategy } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  SWARM_MAX_MEMBERS,
  SwarmBoardReadInput,
  SwarmBoardReadResult,
  SwarmBoardWriteInput,
  SwarmBoardWriteResult,
  SwarmForumPageInput,
  SwarmForumPostInput,
  SwarmForumReadInput,
  SwarmForumReadResult,
  SwarmHandle,
  SwarmId,
  SwarmMemberState,
  SwarmStartInput,
  SwarmStatus,
} from "@t3tools/contracts/swarm";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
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
      "Read your swarm's forum: numbered posts from your teammates and from the user (`from: \"user\"`), oldest first, with the roster and each agent's state. A relative path in a post is relative to its author's `root`; `files` are absolute. `boardChanges` lists board claims changed since you last read. Omit `after` to get what you have not read; pass `nextAfter` back while `hasMore`. Only for a thread in a swarm.",
    parameters: SwarmForumReadInput,
    success: SwarmForumReadResult,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("forum_post", {
    ...shared,
    description:
      "Post to your swarm's forum as your handle: what you are taking, a question, a result. The user reads it and answers there. `replyTo` a post number to answer it. Replying to a post or writing `@handle` starts that teammate's next turn; other posts wake nobody. Markdown, at most 8 KiB: cite posts as `#12` and board claims as `claim 7`. Put larger data in a file and list it in `files`.",
    parameters: Schema.Struct({
      ...SwarmForumPostInput.fields,
      files: SwarmForumPostInput.fields.files.annotate({
        description:
          "Up to 8 files in your workspace that the post is about (logs, captures, reports), by path.",
      }),
    }),
    success: Schema.Struct({ number: PositiveInt }),
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("swarm_board_read", {
    ...shared,
    description:
      "Read your swarm's evidence board: a count per column and the 50 most recently changed claims (`column` narrows), each with its column (`fact`: checked and holds; `dubious`: not settled; `false`: checked and does not hold), who checked it and whether newer evidence contests it. With `claim`: that claim's evidence and move history. Only for a thread in a swarm.",
    parameters: SwarmBoardReadInput,
    success: SwarmBoardReadResult,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("swarm_board_write", {
    ...shared,
    description:
      "Add a claim to your swarm's evidence board, attach evidence to one, or move one; one call can do all three. `statement` adds a claim: one short statement that can be checked, at most 300 characters, starting in `dubious`. `claim` names an existing one; use it when the board already says this. `move` to `fact` when you checked it and it holds (needs supporting evidence), to `false` when you checked it and it does not (needs opposing evidence), to `dubious` when it is unsettled. Moving a claim to the column it is in records that you re-checked it. Moving it back to `fact` or `false` after someone moved it out needs new evidence in the same call. Wakes nobody.",
    parameters: Schema.Struct({
      ...SwarmBoardWriteInput.fields,
      evidence: SwarmBoardWriteInput.fields.evidence.annotate({
        description:
          "Up to 5. Each has a `note` saying what it shows (at most 500 characters) and one source a teammate can re-check: `post` (a forum post number), `file` (a path, with :line; read live, so for a result that can change paste `output` or name the commit in `note`), `url` (http or https), or `output` (the command and its output, at most 2000 characters).",
      }),
      move: SwarmBoardWriteInput.fields.move.annotate({
        description: "`reason`: one line, at most 200 characters.",
      }),
    }),
    success: SwarmBoardWriteResult,
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("swarm_start", {
    ...shared,
    description:
      "Start a swarm: several agents, each a new thread, working on one `goal` and coordinating through a shared forum. Use it only when the user asks for a swarm; for one helper use `delegate_task`. Each member gets the goal, the roster and the forum protocol as its first message, and a new worktree unless `workspaceStrategy` says otherwise. You are not a member: follow it with `swarm_read`. Mention members with their `link`.",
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
  Tool.make("swarm_read", {
    ...shared,
    description:
      "Follow a swarm you are not in. With `swarmId`: its goal, status, roster, evidence board (counts and latest claims) and newest forum posts, oldest first; `before` pages back; `claim` reads one board claim's evidence. Without: the project's swarms. Marks nothing read.",
    parameters: Schema.Struct({
      swarmId: Schema.optional(SwarmId),
      projectId: Schema.optional(ProjectId),
      before: Schema.optional(SwarmForumPageInput.fields.before),
      limit: SwarmForumPageInput.fields.limit,
      claim: Schema.optional(PositiveInt),
    }),
    success: Schema.Struct({
      swarms: Schema.optional(
        Schema.Array(
          Schema.Struct({
            swarmId: SwarmId,
            title: Schema.String,
            status: SwarmStatus,
            memberCount: NonNegativeInt,
            postCount: NonNegativeInt,
          }),
        ),
      ),
      goal: Schema.optional(Schema.String),
      status: Schema.optional(SwarmStatus),
      roster: Schema.optional(
        Schema.Array(
          Schema.Struct({
            handle: SwarmHandle,
            threadId: ThreadId,
            link: Schema.String,
            model: Schema.String,
            state: SwarmMemberState,
            /** What a relative path in this agent's posts is relative to. */
            root: Schema.optional(Schema.String),
          }),
        ),
      ),
      posts: Schema.optional(SwarmForumReadResult.fields.posts),
      /** Older posts remain: pass the oldest post's number as `before`. */
      hasMore: Schema.optional(Schema.Boolean),
      /** With the newest posts only: every column's count and the latest claims. */
      board: Schema.optional(
        Schema.Struct({
          counts: SwarmBoardReadResult.fields.counts,
          claims: SwarmBoardReadResult.fields.claims,
        }),
      ),
      /** With `claim`: that claim alone. */
      claim: SwarmBoardReadResult.fields.claim,
    }),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
  Tool.make("swarm_control", {
    ...shared,
    description:
      "Stop, resume or delete a swarm, only when the user asks. `stop` ends every member's turn. `delete` needs a stopped swarm and removes its forum, evidence board and uploaded files; member threads stay.",
    parameters: Schema.Struct({
      swarmId: SwarmId,
      action: Schema.Literals(["stop", "resume", "delete"]),
    }),
    success: Schema.Struct({
      swarmId: SwarmId,
      status: Schema.Literals([...SwarmStatus.literals, "deleted"]),
    }),
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, true)
    .annotate(Tool.Idempotent, true),
);
