import * as Schema from "effect/Schema";
import {
  CommandId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import {
  OrchestrationV2CreationSource,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
} from "./orchestrationV2.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

export const SWARM_MAX_MEMBERS = 8;
const SWARM_POST_MAX_BYTES = 8 * 1024;
export const SWARM_FORUM_SNAPSHOT_POSTS = 200;
/** Handed out in order to members that name no handle of their own. */
export const SWARM_DEFAULT_HANDLES = ["ada", "bo", "cy", "dee", "eli", "fay", "gus", "hal"];

export const SwarmId = TrimmedNonEmptyString.pipe(Schema.brand("SwarmId"));
export type SwarmId = typeof SwarmId.Type;
/** What agents type after `@`, so it stays one lowercase word. */
export const SwarmHandle = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_-]{0,23}$/));
export const SwarmStatus = Schema.Literals(["running", "stopped"]);
export type SwarmStatus = typeof SwarmStatus.Type;
/** Read from the member's thread, never stored: `waiting` is a turn held on a person's answer. */
export const SwarmMemberState = Schema.Literals(["working", "waiting", "idle", "missing"]);
export type SwarmMemberState = typeof SwarmMemberState.Type;

const utf8 = new TextEncoder();
export const SwarmPostBody = TrimmedNonEmptyString.check(
  Schema.makeFilter((body) => utf8.encode(body).length <= SWARM_POST_MAX_BYTES, {
    expected: "a body of at most 8 KiB",
  }),
);
const SwarmGoal = TrimmedNonEmptyString.check(Schema.isMaxLength(4000));

export const SwarmMember = Schema.Struct({
  handle: SwarmHandle,
  ordinal: NonNegativeInt,
  threadId: ThreadId,
  modelSelection: ModelSelection,
  state: SwarmMemberState,
});
export type SwarmMember = typeof SwarmMember.Type;

const swarmFields = {
  id: SwarmId,
  projectId: ProjectId,
  goal: SwarmGoal,
  status: SwarmStatus,
  postCount: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
};
export const SwarmSummary = Schema.Struct({
  ...swarmFields,
  /** Any member working or waiting. */
  working: Schema.Boolean,
  memberCount: NonNegativeInt,
});
export type SwarmSummary = typeof SwarmSummary.Type;

export const Swarm = Schema.Struct({ ...swarmFields, members: Schema.Array(SwarmMember) });
export type Swarm = typeof Swarm.Type;

const forumPostFields = {
  number: PositiveInt,
  /** The agent that wrote the post; null when a person did. */
  authorHandle: Schema.NullOr(SwarmHandle),
  replyTo: Schema.NullOr(PositiveInt),
  body: Schema.String,
  createdAt: IsoDateTime,
};
export const SwarmForumPost = Schema.Struct({
  ...forumPostFields,
  /** A person's client. The label names it to others; the session tells its own client "you". */
  authorLabel: Schema.NullOr(Schema.String),
  authorSession: Schema.NullOr(Schema.String),
});
export type SwarmForumPost = typeof SwarmForumPost.Type;

export const SwarmKey = Schema.Struct({ swarmId: SwarmId });
export type SwarmKey = typeof SwarmKey.Type;
export const SwarmListInput = Schema.Struct({ projectId: ProjectId });
export type SwarmListInput = typeof SwarmListInput.Type;
export const SwarmListResult = Schema.Struct({ swarms: Schema.Array(SwarmSummary) });
export type SwarmListResult = typeof SwarmListResult.Type;
export const SwarmDeleteResult = Schema.Struct({ projectId: ProjectId });
export type SwarmDeleteResult = typeof SwarmDeleteResult.Type;

export const SwarmMemberInput = Schema.Struct({
  modelSelection: ModelSelection,
  handle: Schema.optional(SwarmHandle),
});
export const SwarmStartInput = Schema.Struct({
  commandId: CommandId,
  projectId: ProjectId,
  goal: SwarmGoal,
  members: Schema.Array(SwarmMemberInput).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(SWARM_MAX_MEMBERS),
  ),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  /** Default: each member in a new worktree of its own, from the project's `HEAD`. */
  workspaceStrategy: Schema.optional(OrchestrationV2ThreadLaunchWorkspaceStrategy),
  creationSource: Schema.optional(OrchestrationV2CreationSource),
});
export type SwarmStartInput = typeof SwarmStartInput.Type;
export const SwarmResumeInput = Schema.Struct({
  swarmId: SwarmId,
  creationSource: Schema.optional(OrchestrationV2CreationSource),
});
export type SwarmResumeInput = typeof SwarmResumeInput.Type;

export const SwarmForumPostInput = Schema.Struct({
  body: SwarmPostBody,
  replyTo: Schema.optional(PositiveInt),
});
export type SwarmForumPostInput = typeof SwarmForumPostInput.Type;
/** A person's post, from a client. */
export const SwarmPostInput = Schema.Struct({
  swarmId: SwarmId,
  ...SwarmForumPostInput.fields,
  creationSource: Schema.optional(OrchestrationV2CreationSource),
});
export type SwarmPostInput = typeof SwarmPostInput.Type;
export const SwarmPostResult = Schema.Struct({ number: PositiveInt });
export type SwarmPostResult = typeof SwarmPostResult.Type;
export const SwarmForumReadInput = Schema.Struct({
  after: Schema.optional(NonNegativeInt),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
});
export type SwarmForumReadInput = typeof SwarmForumReadInput.Type;
export const SwarmForumRoster = Schema.Array(
  Schema.Struct({ handle: SwarmHandle, model: Schema.String, state: SwarmMemberState }),
);
export const SwarmForumReadResult = Schema.Struct({
  you: SwarmHandle,
  status: SwarmStatus,
  roster: SwarmForumRoster,
  /** What an agent reads: `from` tells the user's posts from teammates', and no client is named. */
  posts: Schema.Array(
    Schema.Struct({
      number: forumPostFields.number,
      from: Schema.Literals(["user", "agent"]),
      authorHandle: forumPostFields.authorHandle,
      replyTo: forumPostFields.replyTo,
      body: forumPostFields.body,
      createdAt: forumPostFields.createdAt,
    }),
  ),
  /** Pass as `after` to continue; unread posts remain while `hasMore`. */
  nextAfter: NonNegativeInt,
  hasMore: Schema.Boolean,
});
export type SwarmForumReadResult = typeof SwarmForumReadResult.Type;

/** First a snapshot, then only what changed: never the whole forum again. */
export const SwarmForumEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    swarm: Swarm,
    /** The newest posts, oldest first. */
    posts: Schema.Array(SwarmForumPost),
  }),
  Schema.Struct({ type: Schema.Literal("post"), post: SwarmForumPost }),
  Schema.Struct({
    type: Schema.Literal("member"),
    handle: SwarmHandle,
    state: SwarmMemberState,
  }),
  Schema.Struct({
    type: Schema.Literal("status"),
    status: SwarmStatus,
    updatedAt: IsoDateTime,
  }),
  Schema.Struct({ type: Schema.Literal("deleted") }),
]);
export type SwarmForumEvent = typeof SwarmForumEvent.Type;

export class SwarmError extends Schema.TaggedError<SwarmError>()("SwarmError", {
  reason: Schema.Literals([
    "not-found",
    "not-a-member",
    "stopped",
    "resume-first",
    "running",
    "invalid-members",
    "invalid-reply",
    "provider-unavailable",
    "launch-failed",
    "storage",
  ]),
  /** The handle or provider instance the refusal is about. */
  subject: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "not-found":
        return "The project or swarm was not found.";
      case "not-a-member":
        return "This thread is not in a swarm.";
      case "stopped":
        return "This swarm is stopped. Posts resume when a person resumes it.";
      case "resume-first":
        return "This swarm is stopped. Resume the swarm first.";
      case "running":
        return "Stop the swarm before deleting it.";
      case "invalid-members":
        return `A swarm needs 1 to ${SWARM_MAX_MEMBERS} members with distinct handles.`;
      case "invalid-reply":
        return "replyTo must be the number of an earlier post in this forum.";
      case "provider-unavailable":
        return `Provider "${this.subject ?? "unknown"}" cannot join a swarm: it has no agent here that can use T3 Code's tools.`;
      case "launch-failed":
        return `The thread for "${this.subject ?? "a member"}" could not be started.`;
      case "storage":
        return "The swarm could not be saved or loaded.";
    }
  }
}

export const isSwarmError = Schema.is(SwarmError);
