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
import { ChatAttachment } from "./chatAttachment.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import {
  OrchestrationV2CreationSource,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
} from "./orchestrationV2.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

export const SWARM_MAX_MEMBERS = 8;
const SWARM_POST_MAX_BYTES = 8 * 1024;
export const SWARM_FORUM_SNAPSHOT_POSTS = 200;
/** How many live swarms an environment's directory lists, newest first. */
export const SWARM_DIRECTORY_LIMIT = 200;
/** Handed out in order to members that name no handle of their own. */
export const SWARM_DEFAULT_HANDLES = ["ada", "bo", "cy", "dee", "eli", "fay", "gus", "hal"];
/** Uploads on a person's post, or workspace files on an agent's. */
export const SWARM_POST_MAX_FILES = 8;
export const SWARM_BOARD_MAX_CLAIMS = 200;
/** Per side, so supporting items can never crowd out a refutation. */
export const SWARM_BOARD_MAX_EVIDENCE_PER_STANCE = 10;
/** The newest moves a claim's detail carries. */
export const SWARM_BOARD_HISTORY_LIMIT = 50;
/** Claims in one `swarm_board_read` list. */
export const SWARM_BOARD_AGENT_PAGE = 50;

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
const SwarmFilePath = TrimmedNonEmptyString.check(Schema.isMaxLength(1024));
export const SWARM_GOAL_MAX_LENGTH = 4000;
const SwarmGoal = TrimmedNonEmptyString.check(Schema.isMaxLength(SWARM_GOAL_MAX_LENGTH));

const SWARM_TAG_PREFIX = "swarm:";
/** The tag every member thread carries. A member's subagents inherit it without being members. */
export const swarmTag = (swarmId: string) => `${SWARM_TAG_PREFIX}${swarmId}`;
export const swarmIdFromTags = (tags: ReadonlyArray<string> | null | undefined) =>
  tags?.find((tag) => tag.startsWith(SWARM_TAG_PREFIX))?.slice(SWARM_TAG_PREFIX.length);

const SWARM_GROUP_PREFIX = "swarm-";
// A swarm's id is a UUID. A stored group that a person or an agent named `swarm-…` is no folder.
const SWARM_GROUP_ID = /^swarm-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
/**
 * Clients list a swarm's member threads as a thread group with this id. The swarm owns that group:
 * no thread is moved into or out of it, and it is never renamed or dissolved.
 */
export const swarmGroupId = (swarmId: string) => `${SWARM_GROUP_PREFIX}${swarmId}`;
export const swarmIdFromGroupId = (groupId: string | null | undefined) =>
  groupId == null ? undefined : SWARM_GROUP_ID.exec(groupId)?.[1];

const SWARM_TITLE_MAX = 60;
/** A swarm's one-line name: the start of its goal's first line. */
export const swarmTitle = (goal: string) => {
  const line = (goal.split("\n")[0] ?? goal).replace(/\p{Cc}/gu, " ").trim();
  return line.length > SWARM_TITLE_MAX ? `${line.slice(0, SWARM_TITLE_MAX - 1).trimEnd()}…` : line;
};

export const SwarmMember = Schema.Struct({
  handle: SwarmHandle,
  ordinal: NonNegativeInt,
  threadId: ThreadId,
  modelSelection: ModelSelection,
  state: SwarmMemberState,
  /** The member's worktree, else the project root. Absent when its thread is gone. */
  root: Schema.optional(Schema.String),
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

/** A file in its author's workspace: a live reference, not a copy. `path` is absolute. */
export const SwarmPostFile = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  sizeBytes: NonNegativeInt,
});
export type SwarmPostFile = typeof SwarmPostFile.Type;

const forumPostFields = {
  number: PositiveInt,
  /** The agent that wrote the post; null when a person did. */
  authorHandle: Schema.NullOr(SwarmHandle),
  replyTo: Schema.NullOr(PositiveInt),
  body: Schema.String,
  createdAt: IsoDateTime,
  /** A person's stored attachments. Absent when there are none. */
  uploads: Schema.optional(Schema.Array(ChatAttachment)),
  /** An agent's workspace files. Absent when there are none. */
  files: Schema.optional(Schema.Array(SwarmPostFile)),
};
export const SwarmForumPost = Schema.Struct({
  ...forumPostFields,
  /** A person's client. The label names it to others; the session tells its own client "you". */
  authorLabel: Schema.NullOr(Schema.String),
  authorSession: Schema.NullOr(Schema.String),
});
export type SwarmForumPost = typeof SwarmForumPost.Type;

/** What thread lists need of a swarm. A member's live state is read from its thread, not sent here. */
export const SwarmDirectoryEntry = Schema.Struct({
  id: SwarmId,
  projectId: ProjectId,
  title: Schema.String,
  status: SwarmStatus,
  createdAt: IsoDateTime,
  members: Schema.Array(
    Schema.Struct({
      handle: SwarmHandle,
      ordinal: NonNegativeInt,
      threadId: ThreadId,
      /** The provider the member started on, so its place among the others never moves. */
      instanceId: ProviderInstanceId,
    }),
  ),
});
export type SwarmDirectoryEntry = typeof SwarmDirectoryEntry.Type;

/** Every swarm of an environment: a snapshot, then one event when a swarm starts, stops, resumes or is deleted. */
export const SwarmDirectoryEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    /** Newest first, at most `SWARM_DIRECTORY_LIMIT`. */
    swarms: Schema.Array(SwarmDirectoryEntry),
  }),
  Schema.Struct({ type: Schema.Literal("upsert"), swarm: SwarmDirectoryEntry }),
  Schema.Struct({ type: Schema.Literal("removed"), swarmId: SwarmId }),
]);
export type SwarmDirectoryEvent = typeof SwarmDirectoryEvent.Type;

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

const forumPostInputFields = { body: SwarmPostBody, replyTo: Schema.optional(PositiveInt) };
/** An agent's post, from `forum_post`. */
export const SwarmForumPostInput = Schema.Struct({
  ...forumPostInputFields,
  files: Schema.optional(
    Schema.Array(SwarmFilePath).check(Schema.isMaxLength(SWARM_POST_MAX_FILES)),
  ),
});
export type SwarmForumPostInput = typeof SwarmForumPostInput.Type;
/** A person's post, from a client. */
export const SwarmPostInput = Schema.Struct({
  swarmId: SwarmId,
  ...forumPostInputFields,
  /** Pending uploads, which the post takes copies of. */
  uploads: Schema.optional(
    Schema.Array(ChatAttachment).check(Schema.isMaxLength(SWARM_POST_MAX_FILES)),
  ),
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
  Schema.Struct({
    handle: SwarmHandle,
    model: Schema.String,
    state: SwarmMemberState,
    /** What a relative path in this agent's posts is relative to. */
    root: Schema.optional(Schema.String),
  }),
);

export const SwarmBoardColumn = Schema.Literals(["fact", "dubious", "false"]);
export type SwarmBoardColumn = typeof SwarmBoardColumn.Type;
export const SwarmBoardStance = Schema.Literals(["supports", "opposes"]);
export type SwarmBoardStance = typeof SwarmBoardStance.Type;

/** What an agent reads of a claim: actors are a handle or `user`. Zero and false are left out. */
export const SwarmBoardClaimForAgent = Schema.Struct({
  claim: PositiveInt,
  column: SwarmBoardColumn,
  statement: Schema.String,
  by: Schema.String,
  supporting: NonNegativeInt,
  opposing: Schema.optional(PositiveInt),
  checkedBy: Schema.Array(Schema.String),
  contested: Schema.optional(Schema.Boolean),
  placedByUser: Schema.optional(Schema.Boolean),
});
export type SwarmBoardClaimForAgent = typeof SwarmBoardClaimForAgent.Type;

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
      /** A teammate's workspace files and the user's stored uploads, by absolute path. */
      files: Schema.optional(Schema.Array(SwarmPostFile)),
    }),
  ),
  /** Pass as `after` to continue; unread posts remain while `hasMore`. */
  nextAfter: NonNegativeInt,
  hasMore: Schema.Boolean,
  /** Claims changed since this member's previous read, newest change first, at most 20. */
  boardChanges: Schema.optional(Schema.Array(SwarmBoardClaimForAgent)),
  boardChangesMore: Schema.optional(Schema.Boolean),
});
export type SwarmForumReadResult = typeof SwarmForumReadResult.Type;

/** Posts older than the ones a client holds, for a forum longer than its snapshot. */
export const SwarmForumPageInput = Schema.Struct({
  swarmId: SwarmId,
  /** Return posts numbered below this one. */
  before: PositiveInt,
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
});
export type SwarmForumPageInput = typeof SwarmForumPageInput.Type;
export const SwarmForumPageResult = Schema.Struct({
  /** Oldest first. */
  posts: Schema.Array(SwarmForumPost),
  hasMore: Schema.Boolean,
});
export type SwarmForumPageResult = typeof SwarmForumPageResult.Type;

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
    /** As on `SwarmMember`. A worktree is bound after its thread starts, so it changes. */
    root: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("status"),
    status: SwarmStatus,
    updatedAt: IsoDateTime,
  }),
  Schema.Struct({ type: Schema.Literal("deleted") }),
]);
export type SwarmForumEvent = typeof SwarmForumEvent.Type;

/** As on a post: a handle for an agent; label and session for a person. */
export const SwarmBoardActor = Schema.Struct({
  handle: Schema.NullOr(SwarmHandle),
  label: Schema.NullOr(Schema.String),
  session: Schema.NullOr(Schema.String),
});
export type SwarmBoardActor = typeof SwarmBoardActor.Type;

/** A claim as the board lists it: the snapshot, the events and the cards. */
export const SwarmBoardClaim = Schema.Struct({
  number: PositiveInt,
  column: SwarmBoardColumn,
  statement: Schema.String,
  createdBy: SwarmBoardActor,
  supporting: NonNegativeInt,
  opposing: NonNegativeInt,
  /** Who moved it into `column` or re-checked it there, after the newest evidence against it. First first, at most 8. */
  checkedBy: Schema.Array(SwarmBoardActor),
  /** Evidence against `column` arrived after the latest move. */
  contested: Schema.Boolean,
  /** A person's latest move holds it in `fact` or `false`: agents cannot move it. */
  placedByPerson: Schema.Boolean,
  /** Rises on every change to the claim, its evidence or its history. */
  revision: PositiveInt,
});
export type SwarmBoardClaim = typeof SwarmBoardClaim.Type;

export const SwarmBoardEvidence = Schema.Struct({
  n: PositiveInt,
  stance: SwarmBoardStance,
  note: Schema.String,
  post: Schema.NullOr(PositiveInt),
  /** Absolute. May end `:line` or `:line-line`. */
  file: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  output: Schema.NullOr(Schema.String),
  by: SwarmBoardActor,
  createdAt: IsoDateTime,
  /** Against the claim's column and newer than its latest move. */
  unanswered: Schema.Boolean,
});
export type SwarmBoardEvidence = typeof SwarmBoardEvidence.Type;

export const SwarmBoardMove = Schema.Struct({
  from: SwarmBoardColumn,
  to: SwarmBoardColumn,
  by: SwarmBoardActor,
  reason: Schema.String,
  at: IsoDateTime,
});
export type SwarmBoardMove = typeof SwarmBoardMove.Type;

export const SwarmBoardClaimDetail = Schema.Struct({
  claim: SwarmBoardClaim,
  createdAt: IsoDateTime,
  evidence: Schema.Array(SwarmBoardEvidence),
  /** Oldest first: the newest `SWARM_BOARD_HISTORY_LIMIT`. */
  moves: Schema.Array(SwarmBoardMove),
});
export type SwarmBoardClaimDetail = typeof SwarmBoardClaimDetail.Type;

/** One of `post`, `file`, `url` and `output` is the source. The service checks it, not the schema. */
export const SwarmBoardEvidenceInput = Schema.Struct({
  stance: SwarmBoardStance,
  note: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
  post: Schema.optional(PositiveInt),
  file: Schema.optional(SwarmFilePath),
  url: Schema.optional(
    Schema.String.check(Schema.isPattern(/^https?:\/\/\S+$/), Schema.isMaxLength(2000)),
  ),
  output: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(2000))),
});
export type SwarmBoardEvidenceInput = typeof SwarmBoardEvidenceInput.Type;

const boardMoveFields = {
  to: SwarmBoardColumn,
  reason: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
};
const boardWriteFields = {
  claim: Schema.optional(PositiveInt),
  statement: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(300))),
  evidence: Schema.optional(Schema.Array(SwarmBoardEvidenceInput).check(Schema.isMaxLength(5))),
};
/** An agent's board write, from `swarm_board_write`. */
export const SwarmBoardWriteInput = Schema.Struct({
  ...boardWriteFields,
  move: Schema.optional(Schema.Struct(boardMoveFields)),
});
export type SwarmBoardWriteInput = typeof SwarmBoardWriteInput.Type;
/** A person's board write, from a client. */
export const SwarmBoardWriteRpcInput = Schema.Struct({
  swarmId: SwarmId,
  ...boardWriteFields,
  move: Schema.optional(
    Schema.Struct({
      ...boardMoveFields,
      /** The column the person was looking at. Clients always send it. */
      from: Schema.optional(SwarmBoardColumn),
    }),
  ),
});
export type SwarmBoardWriteRpcInput = typeof SwarmBoardWriteRpcInput.Type;
export const SwarmBoardWriteResult = Schema.Struct({
  claim: PositiveInt,
  column: SwarmBoardColumn,
  /** The column a move took it out of. */
  from: Schema.optional(SwarmBoardColumn),
  /** Present when true. */
  contested: Schema.optional(Schema.Boolean),
});
export type SwarmBoardWriteResult = typeof SwarmBoardWriteResult.Type;
export const SwarmBoardClaimInput = Schema.Struct({ swarmId: SwarmId, claim: PositiveInt });
export type SwarmBoardClaimInput = typeof SwarmBoardClaimInput.Type;
export const SwarmBoardDeleteInput = Schema.Struct({
  swarmId: SwarmId,
  claim: PositiveInt,
  /** That evidence item only; the claim stays. */
  evidence: Schema.optional(PositiveInt),
});
export type SwarmBoardDeleteInput = typeof SwarmBoardDeleteInput.Type;

/** First a snapshot, then only what changed. Its own stream, so older clients' forum stream never meets it. */
export const SwarmBoardEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    /** Every claim, by number. */
    claims: Schema.Array(SwarmBoardClaim),
  }),
  Schema.Struct({ type: Schema.Literal("claim"), claim: SwarmBoardClaim }),
  Schema.Struct({ type: Schema.Literal("removed"), number: PositiveInt }),
  /** The swarm was deleted; the stream ends. */
  Schema.Struct({ type: Schema.Literal("deleted") }),
]);
export type SwarmBoardEvent = typeof SwarmBoardEvent.Type;

const SwarmBoardCounts = Schema.Struct({
  fact: NonNegativeInt,
  dubious: NonNegativeInt,
  false: NonNegativeInt,
});
export const SwarmBoardReadInput = Schema.Struct({
  claim: Schema.optional(PositiveInt),
  column: Schema.optional(SwarmBoardColumn),
});
export type SwarmBoardReadInput = typeof SwarmBoardReadInput.Type;
export const SwarmBoardReadResult = Schema.Struct({
  counts: Schema.optional(SwarmBoardCounts),
  /** Most recently changed first. */
  claims: Schema.optional(Schema.Array(SwarmBoardClaimForAgent)),
  /** Claims beyond this page exist: narrow with `column`, or read one by number. */
  more: Schema.optional(Schema.Boolean),
  claim: Schema.optional(
    Schema.Struct({
      ...SwarmBoardClaimForAgent.fields,
      evidence: Schema.Array(
        Schema.Struct({
          n: PositiveInt,
          stance: SwarmBoardStance,
          by: Schema.String,
          note: Schema.String,
          post: Schema.optional(PositiveInt),
          file: Schema.optional(Schema.String),
          url: Schema.optional(Schema.String),
          output: Schema.optional(Schema.String),
          createdAt: IsoDateTime,
          unanswered: Schema.optional(Schema.Boolean),
        }),
      ),
      /** Oldest first. */
      history: Schema.Array(
        Schema.Struct({
          from: SwarmBoardColumn,
          to: SwarmBoardColumn,
          by: Schema.String,
          reason: Schema.String,
          at: IsoDateTime,
        }),
      ),
    }),
  ),
});
export type SwarmBoardReadResult = typeof SwarmBoardReadResult.Type;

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
    "invalid-file",
    "claim-not-found",
    "board-full",
    "evidence-full",
    "needs-evidence",
    "invalid-evidence",
    "invalid-board-write",
    "duplicate-claim",
    "claim-changed",
    "user-placed",
    "last-evidence",
  ]),
  /** What the refusal is about: a handle, a provider instance, a file or a claim number. */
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
        return `A swarm needs 1 to ${SWARM_MAX_MEMBERS} members with distinct handles, none named \`user\`.`;
      case "invalid-reply":
        return "replyTo must be the number of an earlier post in this forum.";
      case "provider-unavailable":
        return `Provider "${this.subject ?? "unknown"}" cannot join a swarm: it has no agent here that can use T3 Code's tools.`;
      case "launch-failed":
        return `The thread for "${this.subject ?? "a member"}" could not be started.`;
      case "storage":
        return "The swarm could not be saved or loaded.";
      case "invalid-file":
        return `"${this.subject ?? "That path"}" is not a file in your workspace.`;
      case "claim-not-found":
        return "That claim is not on the board.";
      case "board-full":
        return `The board is full (${SWARM_BOARD_MAX_CLAIMS} claims). Ask the user in the forum to delete settled or repeated claims.`;
      case "evidence-full":
        return `This claim already has ${SWARM_BOARD_MAX_EVIDENCE_PER_STANCE} evidence items on that side. Cite the strongest one instead.`;
      case "needs-evidence":
        return "A claim moves to `fact` only with supporting evidence and to `false` only with opposing evidence, and back to a column it was moved out of only with evidence newer than that move. Add `evidence` in the same call, or move it to `dubious` and reply to the other side in the forum.";
      case "invalid-evidence":
        return "Each evidence item needs a source: `post` (a post number in this forum), `file`, `url` or `output`.";
      case "invalid-board-write":
        return "Pass `statement` for a new claim, or `claim` with `evidence` or `move`.";
      case "duplicate-claim":
        return `claim ${this.subject ?? "on the board"} already says this. Pass \`claim: ${this.subject ?? "its number"}\` with your evidence.`;
      case "user-placed":
        return "The user moved this claim. Add evidence and ask them in the forum to move it.";
      // The last two only answer a person's client, which shows its own copy.
      case "claim-changed":
        return "This claim changed while you were looking. Check it and try again.";
      case "last-evidence":
        return "This is the only evidence that keeps the claim in its column. Move the claim to Dubious first.";
    }
  }
}

export const isSwarmError = Schema.is(SwarmError);
