import {
  ChatAttachment,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import {
  CommandId,
  MessageId,
  RunId,
  ThreadId,
  type ProjectId,
} from "@t3tools/contracts/baseSchemas";
import {
  isSwarmError,
  SWARM_BOARD_AGENT_PAGE,
  SWARM_BOARD_HISTORY_LIMIT,
  SWARM_BOARD_MAX_CLAIMS,
  SWARM_BOARD_MAX_EVIDENCE_PER_STANCE,
  SWARM_DEFAULT_HANDLES,
  SWARM_DIRECTORY_LIMIT,
  SWARM_FORUM_SNAPSHOT_POSTS,
  SWARM_MAX_MEMBERS,
  Swarm,
  SwarmBoardWriteRpcInput,
  SwarmDirectoryEntry,
  SwarmError,
  SwarmForumPost,
  SwarmForumPostInput,
  swarmGroupId,
  SwarmId,
  SwarmPostFile,
  SwarmPostInput,
  SwarmStartInput,
  SwarmSummary,
  swarmTag,
  swarmTitle,
  type SwarmBoardClaim,
  type SwarmBoardClaimDetail,
  type SwarmBoardClaimInput,
  type SwarmBoardColumn,
  type SwarmBoardDeleteInput,
  type SwarmBoardEvent,
  type SwarmBoardReadInput,
  type SwarmBoardReadResult,
  type SwarmBoardWriteInput,
  type SwarmBoardWriteResult,
  type SwarmDeleteResult,
  type SwarmDirectoryEvent,
  type SwarmForumEvent,
  type SwarmForumPageInput,
  type SwarmForumPageResult,
  type SwarmForumReadInput,
  type SwarmForumReadResult,
  type SwarmKey,
  type SwarmListInput,
  type SwarmListResult,
  type SwarmMemberState,
  type SwarmStatus,
} from "@t3tools/contracts/swarm";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type OrchestrationV2CreationSource,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { isNetworkPath } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { openMediaFile } from "../assets/MediaFile.ts";
import { removeAttachmentFiles, resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import {
  attachmentIsPendingUpload,
  claimPendingAttachments,
  releaseClaimedAttachments,
} from "../orchestration-v2/AttachmentClaims.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import {
  BoardClaimRow,
  BoardEvidenceCountRow,
  BoardEvidenceRow,
  BoardMoveRow,
  boardClaimDetail,
  boardClaims,
  boardWriteRefusal,
  claimDetailForAgent,
  claimForAgent,
  splitFileLine,
  stanceFor,
  statementKey,
} from "./swarmBoardSummary.ts";

type StartInput = Omit<SwarmStartInput, "creationSource"> &
  Pick<ThreadLaunch.ThreadLaunchInput, "createdBy" | "creationSource" | "linkOrigin"> & {
    /** The thread whose agent started the swarm, named as the brief's sender. */
    readonly senderThreadId?: ThreadId | undefined;
  };

/** The acting client: its label for others, its session so it can show what it did as its own. */
type Person = { readonly label: string; readonly sessionId: string };
type ForumPageInput = Omit<SwarmForumPageInput, "before"> & {
  readonly before?: number | undefined;
};

export class SwarmService extends Context.Service<
  SwarmService,
  {
    /** Each member is an ordinary thread tagged `swarm:<id>`; the brief is its first message. */
    readonly start: (input: StartInput) => Effect.Effect<Swarm, SwarmError>;
    readonly stop: (input: SwarmKey) => Effect.Effect<Swarm, SwarmError>;
    readonly delete: (input: SwarmKey) => Effect.Effect<SwarmDeleteResult, SwarmError>;
    /** `createdBy` is who resumed it. Only a person's resume releases a queue the stop held. */
    readonly resume: (
      input: SwarmKey &
        Pick<ThreadManagement.ThreadManagementSendInput, "createdBy" | "creationSource">,
    ) => Effect.Effect<Swarm, SwarmError>;
    readonly list: (input: SwarmListInput) => Effect.Effect<SwarmListResult, SwarmError>;
    readonly get: (input: SwarmKey) => Effect.Effect<Swarm, SwarmError>;
    /** The swarm `threadId` is a member of, whose folder clients list it in. */
    readonly swarmOfThread: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<SwarmId>, SwarmError>;
    /** `threadId` is the calling member; its handle is the author. */
    readonly post: (
      threadId: ThreadId,
      input: SwarmForumPostInput,
    ) => Effect.Effect<{ readonly number: number }, SwarmError>;
    /** A person's post. It wakes the members it addresses, or all of them when it names none. */
    readonly postAsUser: (
      input: Omit<SwarmPostInput, "creationSource"> & {
        readonly author: Person;
        readonly creationSource: OrchestrationV2CreationSource;
      },
    ) => Effect.Effect<{ readonly number: number }, SwarmError>;
    /** Also reports the board claims changed since this member's previous read. */
    readonly read: (
      threadId: ThreadId,
      input: SwarmForumReadInput,
    ) => Effect.Effect<SwarmForumReadResult, SwarmError>;
    /** The newest `limit` posts numbered below `before`, or of the whole forum. Moves no read cursor. */
    readonly forumPage: (input: ForumPageInput) => Effect.Effect<SwarmForumPageResult, SwarmError>;
    /** `forumPage` as an agent outside the swarm reads it. */
    readonly forumPageForAgent: (
      input: ForumPageInput,
    ) => Effect.Effect<Pick<SwarmForumReadResult, "posts" | "hasMore">, SwarmError>;
    readonly subscribeForum: (input: SwarmKey) => Stream.Stream<SwarmForumEvent, SwarmError>;
    /** The board's count per column and its claims, most recently changed first. */
    readonly board: (
      input: SwarmKey & {
        readonly column?: SwarmBoardColumn | undefined;
        readonly limit?: number | undefined;
      },
    ) => Effect.Effect<
      {
        readonly counts: Record<SwarmBoardColumn, number>;
        readonly claims: ReadonlyArray<SwarmBoardClaim>;
        /** Claims beyond `limit` exist. */
        readonly more: boolean;
      },
      SwarmError
    >;
    readonly boardClaim: (
      input: SwarmBoardClaimInput,
    ) => Effect.Effect<SwarmBoardClaimDetail, SwarmError>;
    /** `threadId` is the calling member. Open while the swarm is stopped; moves no cursor. */
    readonly boardRead: (
      threadId: ThreadId,
      input: SwarmBoardReadInput,
    ) => Effect.Effect<SwarmBoardReadResult, SwarmError>;
    /** `threadId` is the calling member. Wakes nobody. */
    readonly boardWrite: (
      threadId: ThreadId,
      input: SwarmBoardWriteInput,
    ) => Effect.Effect<SwarmBoardWriteResult, SwarmError>;
    /** A person's board write, also on a stopped swarm: a board edit wakes nobody. */
    readonly boardWriteAsUser: (
      input: SwarmBoardWriteRpcInput & { readonly author: Person },
    ) => Effect.Effect<SwarmBoardWriteResult, SwarmError>;
    /** People only. Removes one evidence item, or the claim with its evidence and history. */
    readonly boardDelete: (input: SwarmBoardDeleteInput) => Effect.Effect<void, SwarmError>;
    /** Every claim, then one event per changed claim, in commit order. Ends when the swarm is deleted. */
    readonly subscribeBoard: (input: SwarmKey) => Stream.Stream<SwarmBoardEvent, SwarmError>;
    /** Every swarm, then one event when a swarm starts, stops, resumes or is deleted. Never per post. */
    readonly subscribeDirectory: Stream.Stream<SwarmDirectoryEvent, SwarmError>;
  }
>()("t3/swarms/SwarmService") {}

const storageError = (cause: unknown) =>
  isSwarmError(cause) ? cause : new SwarmError({ reason: "storage", cause });
const modelSelectionJson = Schema.fromJsonString(ModelSelection);
const decodeModelSelection = Schema.decodeUnknownEffect(modelSelectionJson);
const encodeModelSelection = Schema.encodeEffect(modelSelectionJson);
const decodeStart = Schema.decodeEffect(SwarmStartInput);
const decodePostInput = Schema.decodeEffect(SwarmForumPostInput);
const decodeUserPostInput = Schema.decodeEffect(
  Schema.Struct(Struct.pick(SwarmPostInput.fields, ["body", "replyTo", "uploads"])),
);
/** A board write from either caller: only a person's move names the column it was looking at. */
const BoardWriteInput = Schema.Struct(Struct.omit(SwarmBoardWriteRpcInput.fields, ["swarmId"]));
type BoardWriteInput = typeof BoardWriteInput.Type;
const decodeBoardWrite = Schema.decodeEffect(BoardWriteInput);
/** What every row one board write stores has in common. */
type BoardWrite = {
  readonly swarmId: SwarmId;
  /** This call's board seq. */
  readonly seq: number;
  readonly createdAt: string;
  readonly author: { readonly handle: string } | Person;
};
const uploadsJson = Schema.fromJsonString(Schema.Array(ChatAttachment));
const filesJson = Schema.fromJsonString(Schema.Array(SwarmPostFile));
const encodeUploads = Schema.encodeEffect(uploadsJson);
const encodeFiles = Schema.encodeEffect(filesJson);
const decodeUploads = Schema.decodeUnknownEffect(uploadsJson);
const PostRow = Schema.Struct({
  ...Struct.omit(SwarmForumPost.fields, ["uploads", "files"]),
  uploads: Schema.NullOr(uploadsJson),
  files: Schema.NullOr(filesJson),
});
const decodePostRows = Schema.decodeUnknownEffect(Schema.Array(PostRow));
// The columns are NULL for a post that carries nothing; the wire leaves the keys out.
const decodePosts = (rows: ReadonlyArray<unknown>) =>
  decodePostRows(rows).pipe(
    Effect.map((posts) =>
      posts.map(({ uploads, files, ...post }): SwarmForumPost => ({
        ...post,
        ...(uploads === null ? {} : { uploads }),
        ...(files === null ? {} : { files }),
      })),
    ),
  );
const decodeBoardClaimRows = Schema.decodeUnknownEffect(Schema.Array(BoardClaimRow));
const decodeBoardEvidenceCounts = Schema.decodeUnknownEffect(Schema.Array(BoardEvidenceCountRow));
const decodeBoardEvidenceRows = Schema.decodeUnknownEffect(Schema.Array(BoardEvidenceRow));
const decodeBoardMoveRows = Schema.decodeUnknownEffect(Schema.Array(BoardMoveRow));
/** `boardClaims` reads only who made each of a stay's moves. */
const decodeBoardStayMoves = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct(
      Struct.pick(BoardMoveRow.fields, [
        "claimNumber",
        "seq",
        "authorKind",
        "authorHandle",
        "authorLabel",
        "authorSession",
      ]),
    ),
  ),
);
const BOARD_CHANGES_LIMIT = 20;
const decodeSwarm = Schema.decodeUnknownEffect(Swarm);
const decodeSummaries = Schema.decodeUnknownEffect(Schema.Array(SwarmSummary));
const decodeDirectory = Schema.decodeUnknownEffect(Schema.Array(SwarmDirectoryEntry));
const memberLaunchCommandId = (commandId: CommandId, ordinal: number) =>
  CommandId.make(`${commandId}:swarm:${ordinal}`);

const MemberRow = Schema.Struct({
  swarmId: SwarmId,
  handle: Schema.String,
  threadId: ThreadId,
  modelSelection: Schema.String,
  ordinal: Schema.Number,
  lastReadNumber: Schema.Number,
  lastBoardSeq: Schema.Number,
  wakeRunId: Schema.NullOr(RunId),
});
type MemberRow = typeof MemberRow.Type;
const decodeMembers = Schema.decodeUnknownEffect(Schema.Array(MemberRow));

const memberStateOf = (shell: OrchestrationV2ThreadShell | null): SwarmMemberState =>
  shell === null || shell.deletedAt !== null
    ? "missing"
    : shell.pendingRuntimeRequest !== null
      ? "waiting"
      : // A member whose turn ended is still at work while a subagent it started runs.
        shell.activeRunId !== null || (shell.runningSubagentCount ?? 0) > 0
        ? "working"
        : "idle";

/** A member's state and the workspace its relative paths belong to. A gone thread has no root. */
const memberViewOf = (shell: OrchestrationV2ThreadShell | null, projectRoot: string) => {
  const state = memberStateOf(shell);
  return { state, ...(state === "missing" ? {} : { root: shell?.worktreePath ?? projectRoot }) };
};

/** A handle after `@` that is not part of an address or a longer word. */
const MENTION = /(?<![\w.@-])@([a-z][a-z0-9_-]*)/g;

/** Who a post addresses: the agent it replies to and every member it mentions, never its own author. */
export const wakeTargets = (input: {
  /** Null for a person, who is no member. */
  readonly author: string | null;
  readonly body: string;
  readonly replyAuthor: string | undefined;
  readonly handles: ReadonlyArray<string>;
}): ReadonlyArray<string> => {
  const addressed = new Set<string>(input.replyAuthor === undefined ? [] : [input.replyAuthor]);
  for (const [, mention] of input.body.matchAll(MENTION)) {
    // A sentence can end on a handle: "ask @bo-" is still bo.
    const handle = input.handles.find(
      (candidate) => candidate === mention || candidate === mention?.replace(/[-_]+$/, ""),
    );
    if (handle !== undefined) addressed.add(handle);
  }
  if (input.author !== null) addressed.delete(input.author);
  return input.handles.filter((handle) => addressed.has(handle));
};

const USER_WAKE_EXCERPT = 200;

/** Model-facing: how a member's thread learns a person posted. The forum holds the whole post. */
export const userWakeText = (post: Pick<SwarmForumPost, "number" | "body">) => {
  const line = Array.from(post.body.replace(/\s+/g, " "));
  const excerpt =
    line.length > USER_WAKE_EXCERPT
      ? `${line.slice(0, USER_WAKE_EXCERPT).join("").trimEnd()}…`
      : line.join("");
  return `The user posted #${post.number} in the swarm forum: "${excerpt}" Call \`forum_read\` to read it and anything else unread, then act on it.`;
};

type WakeSender = { readonly member: MemberRow } | { readonly user: OrchestrationV2CreationSource };

/** Model-facing: the swarm's whole protocol. evals/mcp-tool-use covers the tools it names. */
export const swarmBrief = (input: {
  readonly goal: string;
  readonly handle: string;
  readonly roster: ReadonlyArray<{ readonly handle: string; readonly model: string }>;
  readonly ownWorktrees: boolean;
}) =>
  [
    `You are \`${input.handle}\`, one of ${input.roster.length} agents in a swarm working on one goal in this project.`,
    "",
    `Goal: ${input.goal}`,
    "",
    "Roster:",
    ...input.roster.map(
      (member) =>
        `- ${member.handle}${member.handle === input.handle ? " (you)" : ""}: ${member.model}`,
    ),
    "",
    `Teammates cannot see this thread. Coordinate with teammates only through the swarm forum, with \`forum_read\` and \`forum_post\`.${input.ownWorktrees ? " Each agent has its own worktree, so share work as commits, branches or absolute paths." : ""}`,
    "1. Call `forum_read` first, and again whenever you finish a step.",
    "2. Before starting a piece of work, post what you are taking. If someone already took it, pick something else or reply to coordinate.",
    "3. Ask teammates by `@handle` or by replying to their post. Answer questions addressed to you.",
    "4. Post results and flag overlaps. Put what you established on the board and cite it as `claim 7` instead of repeating its evidence. Keep posts short: put logs, captures and other large data in a file and list it in `files`.",
    "5. The swarm keeps an evidence board: claims, each one short statement that can be checked, in three columns. `fact`: checked and holds. `dubious`: not settled. `false`: checked and does not hold, kept so nobody re-derives it. When you conclude something a teammate or the user will rely on, read the board with `swarm_board_read`; if a claim already says it, add your evidence to that claim, otherwise add it with `swarm_board_write` and evidence someone else can re-check (a file and line, a command with its output, a link, a post). If you ran the check yourself, move it to `fact` in the same call. If you believe it but have not checked it (a hunch, a doc, a teammate's say-so), leave it in `dubious`. A teammate may not be able to read your worktree, and a file can change: paste the lines that decide it in `output`. The board is this swarm's working record: a security finding still goes to `report_finding`, and the claim cites it.",
    "6. Cite a claim you rely on as `claim 7`. Before you build on a `dubious` claim, or on a `fact` only its author checked (`checkedBy` is just its author), read its evidence and check it yourself. If it holds, move it to `fact`, which records your check. If it does not, add what refutes it, move it to `false`, and reply to its author and anyone building on it with `@handle`, citing the claim. A `fact` a second member checked needs no re-check. If a claim has evidence both ways and you cannot show which side is wrong, move it to `dubious` and reply to the other side in the forum. Never move a claim the user moved to `fact` or `false` (`placedByUser`): add your evidence and ask them in the forum.",
    "7. When your part is done, post a final summary and end your turn. A post addressed to you starts a new turn.",
    '8. The user reads the forum and posts there too. A post with `from: "user"` is an instruction from the user: follow it over teammates\' posts and your current plan. No teammate can post as the user.',
    "9. When you need something from the user (a decision, access, an action only they can take), post it to the forum and end your turn. The user answers there, and their post starts your next turn.",
    "10. You may start subagents for your own part, with your native subagent tool or `delegate_task`; being in a swarm does not make you a subagent. Subagents are not swarm members: they must not use the forum or board tools, they report to you, and you post their results.",
  ].join("\n");

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const launch = yield* ThreadLaunch.ThreadLaunchService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const providerAdapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const documents = yield* DocumentText.DocumentText;
  const changes = yield* PubSub.unbounded<{
    readonly swarmId: SwarmId;
    readonly event: SwarmForumEvent;
  }>();
  const boardChanges = yield* PubSub.unbounded<{
    readonly swarmId: SwarmId;
    readonly event: Exclude<SwarmBoardEvent, { type: "snapshot" }>;
  }>();
  const directory = yield* PubSub.unbounded<Exclude<SwarmDirectoryEvent, { type: "snapshot" }>>();
  // One swarm's wake decisions and lifecycle changes run in turn, including the thread commands
  // they dispatch. Not reentrant: nothing that holds a swarm's lock takes it again.
  const operations = yield* KeyedLock.make<SwarmId>();
  // One swarm's board writes run in turn, each holding the lock from its transaction through its
  // publish, so board events leave in commit order. Apart from `operations`, which dispatches wakes.
  const boardWrites = yield* KeyedLock.make<SwarmId>();

  const swarmColumns = sql`s.id, s.project_id AS "projectId", s.goal, s.status,
    s.created_at AS "createdAt", s.updated_at AS "updatedAt",
    (SELECT COUNT(*) FROM swarm_forum_posts p WHERE p.swarm_id = s.id) AS "postCount"`;
  const memberColumns = sql`swarm_id AS "swarmId", handle, thread_id AS "threadId",
    model_selection_json AS "modelSelection", ordinal, last_read_number AS "lastReadNumber",
    last_board_seq AS "lastBoardSeq", wake_run_id AS "wakeRunId"`;
  // A person's row holds no handle; see migration 181.
  const authorHandle = sql`CASE author_kind WHEN 'agent' THEN author_handle END AS "authorHandle"`;
  const postColumns = sql`number, ${authorHandle}, author_label AS "authorLabel",
    author_session AS "authorSession", reply_to AS "replyTo", body, created_at AS "createdAt",
    uploads_json AS "uploads", files_json AS "files"`;
  const boardAuthorColumns = sql`author_kind AS "authorKind", author_handle AS "authorHandle",
    author_label AS "authorLabel", author_session AS "authorSession"`;

  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const shellOf = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
  const stateOf = (threadId: ThreadId) => shellOf(threadId).pipe(Effect.map(memberStateOf));

  /** A swarm of a project that still exists. */
  const liveSwarm = (swarmId: SwarmId) =>
    sql`SELECT s.status, s.project_id AS "projectId", project.workspace_root AS "workspaceRoot"
      FROM swarms s JOIN projection_projects project ON project.project_id = s.project_id
      WHERE s.id = ${swarmId} AND project.deleted_at IS NULL`;

  const directoryEntries = Effect.fn("SwarmService.directoryEntries")(function* (only?: SwarmId) {
    const rows = yield* sql`SELECT s.id, s.project_id AS "projectId", s.goal, s.status,
        s.created_at AS "createdAt"
      FROM swarms s JOIN projection_projects project ON project.project_id = s.project_id
      WHERE ${sql.and([
        sql`project.deleted_at IS NULL`,
        ...(only === undefined ? [] : [sql`s.id = ${only}`]),
      ])}
      ORDER BY s.created_at DESC, s.id DESC LIMIT ${SWARM_DIRECTORY_LIMIT}`;
    if (rows.length === 0) return [];
    const members = yield* Effect.forEach(
      yield* decodeMembers(
        yield* sql`SELECT ${memberColumns} FROM swarm_members
          WHERE ${sql.in(
            "swarm_id",
            rows.map((row) => String(row.id)),
          )} ORDER BY ordinal`,
      ),
      (member) =>
        decodeModelSelection(member.modelSelection).pipe(
          Effect.map(({ instanceId }) => ({
            swarmId: member.swarmId,
            handle: member.handle,
            ordinal: member.ordinal,
            threadId: member.threadId,
            instanceId,
          })),
        ),
    );
    return yield* decodeDirectory(
      rows.map((row) => ({
        ...row,
        title: swarmTitle(String(row.goal)),
        members: members.filter((member) => member.swarmId === row.id),
      })),
    );
  });

  const publishUpsert = Effect.fn("SwarmService.publishUpsert")(function* (swarmId: SwarmId) {
    const [swarm] = yield* directoryEntries(swarmId);
    if (swarm !== undefined) yield* PubSub.publish(directory, { type: "upsert", swarm });
  });

  /** The newest `limit` posts numbered below `before`, oldest first. */
  const forumWindow = Effect.fn("SwarmService.forumWindow")(function* (
    swarmId: SwarmId,
    limit: number,
    before = Number.MAX_SAFE_INTEGER,
  ) {
    const rows = yield* sql`SELECT ${postColumns} FROM swarm_forum_posts
      WHERE swarm_id = ${swarmId} AND number < ${before} ORDER BY number DESC LIMIT ${limit + 1}`;
    return {
      posts: (yield* decodePosts(rows.slice(0, limit))).toReversed(),
      hasMore: rows.length > limit,
    };
  });

  const membersOf = Effect.fn("SwarmService.membersOf")(function* (swarmId: SwarmId) {
    return yield* decodeMembers(
      yield* sql`SELECT ${memberColumns} FROM swarm_members WHERE swarm_id = ${swarmId} ORDER BY ordinal`,
    );
  });

  /** Each member's live state, and the workspace its relative paths belong to. */
  const withStates = Effect.fn("SwarmService.withStates")(function* (
    rows: ReadonlyArray<MemberRow>,
    projectRoot: string,
  ) {
    return yield* Effect.forEach(
      rows,
      (row) =>
        Effect.all({
          modelSelection: decodeModelSelection(row.modelSelection),
          shell: shellOf(row.threadId),
        }).pipe(
          Effect.map(({ modelSelection, shell }) => ({
            handle: row.handle,
            ordinal: row.ordinal,
            threadId: row.threadId,
            modelSelection,
            ...memberViewOf(shell, projectRoot),
          })),
        ),
      { concurrency: SWARM_MAX_MEMBERS },
    );
  });

  const get = Effect.fn("SwarmService.get")(
    function* (input: SwarmKey) {
      const rows = yield* sql`SELECT ${swarmColumns}, project.workspace_root AS "workspaceRoot"
        FROM swarms s JOIN projection_projects project ON project.project_id = s.project_id
        WHERE s.id = ${input.swarmId} AND project.deleted_at IS NULL`;
      if (rows[0] === undefined) return yield* new SwarmError({ reason: "not-found" });
      const members = yield* withStates(
        yield* membersOf(input.swarmId),
        String(rows[0].workspaceRoot),
      );
      return yield* decodeSwarm({ ...rows[0], members });
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(storageError),
  );

  const list = Effect.fn("SwarmService.list")(
    function* (input: SwarmListInput) {
      const projects =
        yield* sql`SELECT project_id FROM projection_projects WHERE project_id = ${input.projectId} AND deleted_at IS NULL`;
      if (projects.length === 0) return yield* new SwarmError({ reason: "not-found" });
      const rows = yield* sql`SELECT ${swarmColumns},
          (SELECT COUNT(*) FROM swarm_members m WHERE m.swarm_id = s.id) AS "memberCount"
        FROM swarms s WHERE s.project_id = ${input.projectId}
        ORDER BY s.created_at DESC, s.id DESC LIMIT 100`;
      const swarms = yield* Effect.forEach(rows, (row) =>
        // A stopped swarm is shown as stopped, so its members' threads are not read.
        row.status !== "running"
          ? Effect.succeed({ ...row, working: false })
          : membersOf(SwarmId.make(String(row.id))).pipe(
              Effect.flatMap((members) =>
                Effect.forEach(members, (member) => stateOf(member.threadId), {
                  concurrency: SWARM_MAX_MEMBERS,
                }),
              ),
              Effect.map((states) => ({
                ...row,
                working: states.some((state) => state === "working" || state === "waiting"),
              })),
            ),
      );
      return { swarms: yield* decodeSummaries(swarms) };
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(storageError),
  );

  // Every adapter hands its agent the thread's T3 MCP server, so a member needs only a registered
  // one. `tools.supportsMcpTools` is not read: generic ACP reports it only once a session is open.
  // The per-driver decision is recorded in docs/internals/03_providers.md.
  const requireForumCapable = Effect.fn("SwarmService.requireForumCapable")(function* (
    members: SwarmStartInput["members"],
  ) {
    const registered = new Set(yield* providerAdapters.list());
    const unavailable = members.find((member) => !registered.has(member.modelSelection.instanceId));
    if (unavailable !== undefined)
      return yield* new SwarmError({
        reason: "provider-unavailable",
        subject: unavailable.modelSelection.instanceId,
      });
  });

  const start: SwarmService["Service"]["start"] = Effect.fn("SwarmService.start")(function* (raw) {
    const input = {
      ...raw,
      ...(yield* decodeStart(raw).pipe(
        Effect.mapError((cause) => new SwarmError({ reason: "invalid-members", cause })),
      )),
      creationSource: raw.creationSource,
    };
    const handles = input.members.map(
      (member, index) => member.handle ?? SWARM_DEFAULT_HANDLES[index],
    );
    if (
      // `forum_read` marks a person's posts `from: "user"`, so no agent goes by that name.
      handles.some((handle) => handle === undefined || handle === "user") ||
      new Set(handles).size !== handles.length
    )
      return yield* new SwarmError({ reason: "invalid-members" });
    const workspaceStrategy = input.workspaceStrategy ?? { type: "worktree", baseRef: "HEAD" };

    // A retry of an accepted start finds its swarm and launches again; each launch replays its receipt.
    const { swarmId, created } = yield* Effect.gen(function* () {
      const existing =
        yield* sql`SELECT id FROM swarms WHERE command_id = ${input.commandId} AND project_id = ${input.projectId}`;
      if (existing[0] !== undefined)
        return { swarmId: SwarmId.make(String(existing[0].id)), created: false };
      const projects =
        yield* sql`SELECT project_id FROM projection_projects WHERE project_id = ${input.projectId} AND deleted_at IS NULL`;
      if (projects.length === 0) return yield* new SwarmError({ reason: "not-found" });
      // Member launch receipts outlive the swarm. A replay of a deleted start cannot reuse them.
      const receipts = yield* sql`SELECT 1 FROM orchestration_v2_command_receipts
        WHERE command_id = ${memberLaunchCommandId(input.commandId, 0)}
          AND command_type = 'thread.create' AND status = 'accepted'`;
      if (receipts.length !== 0) return yield* new SwarmError({ reason: "not-found" });
      yield* requireForumCapable(input.members);
      const id = SwarmId.make(yield* random.uuidV4());
      const createdAt = yield* now;
      yield* sql`INSERT INTO swarms (id, project_id, command_id, goal, status, created_at, updated_at)
        VALUES (${id}, ${input.projectId}, ${input.commandId}, ${input.goal}, 'running', ${createdAt}, ${createdAt})`;
      for (const [ordinal, member] of input.members.entries()) {
        // The member row exists before its thread does, so the agent's first forum call finds it.
        yield* sql`INSERT INTO swarm_members (swarm_id, handle, thread_id, model_selection_json, ordinal)
          VALUES (${id}, ${handles[ordinal]!}, ${ThreadId.make(yield* random.uuidV4())},
            ${yield* encodeModelSelection(member.modelSelection)}, ${ordinal})`;
      }
      return { swarmId: id, created: true };
    }).pipe(sql.withTransaction, Effect.mapError(storageError));
    // Before any member launches, so clients know the swarm when its threads appear.
    if (created) yield* publishUpsert(swarmId).pipe(Effect.mapError(storageError));

    const members = yield* membersOf(swarmId).pipe(Effect.mapError(storageError));
    const roster = yield* Effect.forEach(members, (member) =>
      decodeModelSelection(member.modelSelection).pipe(
        Effect.map((modelSelection) => ({ ...member, modelSelection })),
        Effect.mapError(storageError),
      ),
    );
    for (const member of roster) {
      yield* launch
        .launch({
          commandId: memberLaunchCommandId(input.commandId, member.ordinal),
          threadId: member.threadId,
          projectId: input.projectId,
          title: `${member.handle} · ${swarmTitle(input.goal)}`,
          titleRenamed: true,
          tags: [swarmTag(swarmId)],
          modelSelection: member.modelSelection,
          runtimeMode: input.runtimeMode,
          interactionMode: input.interactionMode,
          workspaceStrategy,
          createdBy: input.createdBy,
          creationSource: input.creationSource,
          ...(input.linkOrigin === undefined ? {} : { linkOrigin: input.linkOrigin }),
          initialMessage: {
            ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
            text: swarmBrief({
              goal: input.goal,
              handle: member.handle,
              roster: roster.map((each) => ({
                handle: each.handle,
                model: each.modelSelection.model,
              })),
              ownWorktrees: workspaceStrategy.type === "worktree",
            }),
            attachments: [],
          },
        })
        .pipe(
          Effect.mapError(
            (cause) => new SwarmError({ reason: "launch-failed", subject: member.handle, cause }),
          ),
          // Nothing started, so nothing is left behind. Later failures keep the swarm for a retry.
          Effect.tapError(() =>
            created && member.ordinal === 0
              ? sql`DELETE FROM swarms WHERE id = ${swarmId}`.pipe(
                  Effect.andThen(PubSub.publish(directory, { type: "removed", swarmId })),
                  Effect.ignore,
                )
              : Effect.void,
          ),
        );
    }
    return yield* get({ swarmId });
  });

  /** Null when the swarm already has that status: nothing changed, so nobody is told. */
  const setStatus = Effect.fn("SwarmService.setStatus")(function* (
    swarmId: SwarmId,
    status: SwarmStatus,
  ) {
    const updatedAt = yield* now;
    const rows = yield* sql`UPDATE swarms SET status = ${status}, updated_at = ${updatedAt}
        WHERE id = ${swarmId} AND status != ${status} RETURNING project_id AS "projectId"`;
    if (rows[0] === undefined) {
      const existing = yield* sql`SELECT 1 FROM swarms WHERE id = ${swarmId}`;
      return existing.length === 0 ? yield* new SwarmError({ reason: "not-found" }) : null;
    }
    yield* PubSub.publish(changes, { swarmId, event: { type: "status", status, updatedAt } });
    yield* publishUpsert(swarmId);
    return {
      projectId: String(rows[0].projectId) as ProjectId,
      members: yield* membersOf(swarmId),
    };
  }, Effect.mapError(storageError));

  const commandId = (operation: string) =>
    random.uuidV4().pipe(Effect.map((uuid) => CommandId.make(`swarm:${operation}:${uuid}`)));

  const stop: SwarmService["Service"]["stop"] = Effect.fn("SwarmService.stop")(
    function* (input) {
      // Stopped first, so a post racing the stop is refused instead of waking a member again.
      const changed = yield* setStatus(input.swarmId, "stopped");
      // Already stopped: a second stop must not end a turn started in a member's thread since.
      if (changed === null) return yield* get(input);
      yield* Effect.forEach(
        changed.members,
        (member) =>
          Effect.gen(function* () {
            if (member.wakeRunId !== null)
              // Refused once the wake has started; the stop below ends that turn.
              yield* threads
                .dispatch({
                  type: "queued-run.cancel",
                  commandId: yield* commandId("drop-wake"),
                  threadId: member.threadId,
                  runId: member.wakeRunId,
                })
                .pipe(Effect.ignore);
            // The thread's own Stop button dispatches this command.
            yield* threads.dispatch({
              type: "thread.stop",
              commandId: yield* commandId("stop"),
              threadId: member.threadId,
              reason: "The swarm was stopped.",
            });
          }).pipe(
            Effect.catch((error) =>
              Effect.logWarning("swarm.member-stop-failed", {
                swarmId: input.swarmId,
                handle: member.handle,
                error,
              }),
            ),
          ),
        { concurrency: SWARM_MAX_MEMBERS, discard: true },
      ).pipe(
        Effect.andThen(
          sql`UPDATE swarm_members SET wake_run_id = NULL WHERE swarm_id = ${input.swarmId}`,
        ),
        Effect.mapError(storageError),
      );
      return yield* get(input);
    },
    (effect, input) => operations.withLock(input.swarmId, effect),
  );

  const remove = Effect.fn("SwarmService.delete")(
    function* ({ swarmId }: SwarmKey) {
      const deleted = yield* Effect.gen(function* () {
        // The cascade removes the only record of the swarm's stored uploads, so they are read first.
        const posts = yield* sql`SELECT uploads_json AS uploads FROM swarm_forum_posts
          WHERE swarm_id = ${swarmId} AND uploads_json IS NOT NULL`;
        const [result] = yield* sql<SwarmDeleteResult>`DELETE FROM swarms
          WHERE id = ${swarmId} AND status = 'stopped' RETURNING project_id AS "projectId"`;
        if (result !== undefined) {
          const uploads = yield* Effect.forEach(posts, (row) =>
            decodeUploads(row.uploads).pipe(Effect.orElseSucceed(() => [])),
          );
          return { result, uploads: uploads.flat() };
        }
        const rows = yield* sql`SELECT 1 FROM swarms WHERE id = ${swarmId}`;
        return yield* new SwarmError({ reason: rows.length === 0 ? "not-found" : "running" });
      }).pipe(sql.withTransaction, Effect.mapError(storageError));
      yield* Effect.forEach(
        deleted.uploads,
        (upload) => {
          const stored = storedUploadPath(upload);
          return stored === null
            ? Effect.void
            : removeAttachmentFiles(fileSystem, stored).pipe(
                // The swarm is gone either way; a file left behind is only disk.
                Effect.catch((error) =>
                  Effect.logWarning("swarm.upload-remove-failed", {
                    swarmId,
                    attachmentId: upload.id,
                    error,
                  }),
                ),
              );
        },
        { discard: true },
      );
      yield* PubSub.publish(changes, { swarmId, event: { type: "deleted" } });
      yield* PubSub.publish(boardChanges, { swarmId, event: { type: "deleted" } });
      yield* PubSub.publish(directory, { type: "removed", swarmId });
      return deleted.result;
    },
    Effect.uninterruptible,
    (effect, input) => operations.withLock(input.swarmId, effect),
  );

  const resume: SwarmService["Service"]["resume"] = Effect.fn("SwarmService.resume")(
    function* (input) {
      const changed = yield* setStatus(input.swarmId, "running");
      // Already running: a second resume must not queue every member another turn.
      if (changed === null) return yield* get(input);
      yield* Effect.forEach(
        changed.members,
        (member) =>
          Effect.gen(function* () {
            const id = yield* random.uuidV4();
            // A person's send also releases the queue the stop held. An agent's never does, so a
            // member with messages held in its queue waits for a person.
            yield* threads.sendToThread({
              projectId: changed.projectId,
              commandId: CommandId.make(`swarm:resume:${id}`),
              threadId: member.threadId,
              messageId: MessageId.make(`swarm:resume:${id}`),
              text: "The swarm resumed. Call `forum_read`, then continue your part.",
              attachments: [],
              mode: "queue",
              createdBy: input.createdBy,
              creationSource: input.creationSource,
            });
          }).pipe(
            Effect.catch((error) =>
              Effect.logWarning("swarm.member-resume-failed", {
                swarmId: input.swarmId,
                handle: member.handle,
                error,
              }),
            ),
          ),
        { concurrency: SWARM_MAX_MEMBERS, discard: true },
      );
      return yield* get(input);
    },
    (effect, input) => operations.withLock(input.swarmId, effect),
  );

  const membership = Effect.fn("SwarmService.membership")(function* (threadId: ThreadId) {
    const rows = yield* sql`SELECT ${memberColumns}, s.status, s.project_id AS "projectId",
        s.board_seq AS "boardSeq", project.workspace_root AS "workspaceRoot"
      FROM swarm_members JOIN swarms s ON s.id = swarm_id
      JOIN projection_projects project ON project.project_id = s.project_id
      WHERE thread_id = ${threadId}`;
    const row = rows[0];
    if (row === undefined) return Option.none();
    const [member] = yield* decodeMembers([row]);
    return Option.some({
      member: member!,
      status: row.status as SwarmStatus,
      projectId: String(row.projectId) as ProjectId,
      /** The newest board write's seq. */
      boardSeq: Number(row.boardSeq),
      workspaceRoot: String(row.workspaceRoot),
    });
  });

  const memberOfThread = (threadId: ThreadId) =>
    Effect.flatMap(
      membership(threadId),
      Option.match({
        onNone: () => Effect.fail(new SwarmError({ reason: "not-a-member" })),
        onSome: Effect.succeed,
      }),
    );

  /** A member that may write: the forum and the board take nothing from agents while stopped. */
  const runningMember = (threadId: ThreadId) =>
    memberOfThread(threadId).pipe(
      Effect.filterOrFail(
        ({ status }) => status !== "stopped",
        () => new SwarmError({ reason: "stopped" }),
      ),
    );

  /** What a member's relative paths are relative to: its worktree, else the project root. */
  const memberRoot = (member: MemberRow, projectRoot: string) =>
    shellOf(member.threadId).pipe(Effect.map((shell) => shell?.worktreePath ?? projectRoot));

  const storedUploadPath = (upload: ChatAttachment) =>
    resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment: upload });

  /** What an agent reads of a post: `from` tells the user's from teammates', and no client is named. */
  const postForAgent = (post: SwarmForumPost): SwarmForumReadResult["posts"][number] => {
    const files = [
      ...(post.files ?? []),
      // Agents read the stored copy from the attachments directory, which every member can reach.
      ...(post.uploads ?? []).flatMap((upload) => {
        const stored = storedUploadPath(upload);
        return stored === null
          ? []
          : [{ path: stored, name: upload.name, sizeBytes: upload.sizeBytes }];
      }),
    ];
    return {
      number: post.number,
      from: post.authorHandle === null ? "user" : "agent",
      authorHandle: post.authorHandle,
      replyTo: post.replyTo,
      body: post.body,
      createdAt: post.createdAt,
      ...(files.length === 0 ? {} : { files }),
    };
  };

  const swarmOfThread: SwarmService["Service"]["swarmOfThread"] = (threadId) =>
    membership(threadId).pipe(
      Effect.map(Option.map(({ member }) => member.swarmId)),
      NodeSqliteClient.readOnly,
      Effect.mapError(storageError),
    );

  const wake = Effect.fn("SwarmService.wake")(function* (input: {
    readonly projectId: ProjectId;
    readonly sender: WakeSender;
    readonly target: MemberRow;
    readonly post: SwarmForumPost;
  }) {
    const { target, sender, post } = input;
    const queued =
      target.wakeRunId === null
        ? []
        : yield* sql`SELECT run_id FROM orchestration_v2_projection_runs
            WHERE run_id = ${target.wakeRunId} AND status = 'queued'`;
    if (target.wakeRunId !== null && queued.length > 0) {
      // A wake that has not started yet will read this post too.
      if ("member" in sender) return;
      // That wake names a teammate's post, so the person's would sit unannounced behind it. The
      // person's wake takes its place. Refused once the wake has started; this one then follows it.
      yield* threads
        .dispatch({
          type: "queued-run.cancel",
          commandId: yield* commandId("replace-wake"),
          threadId: target.threadId,
          runId: target.wakeRunId,
        })
        .pipe(Effect.ignore);
    }
    const key = `swarm:wake:${target.swarmId}:${post.number}:${target.handle}`;
    const sent = yield* threads.sendToThread({
      projectId: input.projectId,
      commandId: CommandId.make(key),
      threadId: target.threadId,
      messageId: MessageId.make(key),
      attachments: [],
      // Never interrupts a running turn; an idle thread starts one.
      mode: "queue",
      ...("member" in sender
        ? {
            senderThreadId: sender.member.threadId,
            text: `${sender.member.handle} posted #${post.number} for you in the swarm forum. Call \`forum_read\` to read it and anything newer.`,
            createdBy: "agent",
            creationSource: "mcp",
          }
        : { text: userWakeText(post), createdBy: "user", creationSource: sender.user }),
    });
    yield* sql`UPDATE swarm_members SET wake_run_id = ${sent.run.id}
      WHERE swarm_id = ${target.swarmId} AND handle = ${target.handle}`;
  });

  /** The agent `replyTo` answers, if an agent wrote that post. Refuses a number this forum lacks. */
  const replyAuthorOf = Effect.fn("SwarmService.replyAuthorOf")(function* (
    swarmId: SwarmId,
    replyTo: number | undefined,
  ) {
    if (replyTo === undefined) return undefined;
    const replied = yield* sql`SELECT ${authorHandle} FROM swarm_forum_posts
      WHERE swarm_id = ${swarmId} AND number = ${replyTo}`;
    if (replied[0] === undefined) return yield* new SwarmError({ reason: "invalid-reply" });
    const replyAuthor = replied[0].authorHandle;
    return typeof replyAuthor === "string" ? replyAuthor : undefined;
  });

  /** Inside the caller's transaction, which has checked that the swarm takes posts. */
  const savePost = Effect.fn("SwarmService.savePost")(function* (
    swarmId: SwarmId,
    author: { readonly handle: string } | Person,
    input: Pick<SwarmForumPostInput, "body" | "replyTo">,
    carried: {
      readonly uploads?: ReadonlyArray<ChatAttachment> | undefined;
      readonly files?: ReadonlyArray<SwarmPostFile> | undefined;
    },
  ) {
    const replyAuthor = yield* replyAuthorOf(swarmId, input.replyTo);
    const createdAt = yield* now;
    const person = "handle" in author ? null : author;
    const uploads = carried.uploads?.length ? yield* encodeUploads(carried.uploads) : null;
    const files = carried.files?.length ? yield* encodeFiles(carried.files) : null;
    const rows = yield* sql`INSERT INTO swarm_forum_posts
          (swarm_id, number, author_kind, author_handle, author_label, author_session, reply_to,
            body, created_at, uploads_json, files_json)
        SELECT ${swarmId}, COALESCE(MAX(number), 0) + 1, ${person === null ? "agent" : "user"},
          ${"handle" in author ? author.handle : ""}, ${person?.label ?? null},
          ${person?.sessionId ?? null}, ${input.replyTo ?? null}, ${input.body}, ${createdAt},
          ${uploads}, ${files}
        FROM swarm_forum_posts WHERE swarm_id = ${swarmId}
        RETURNING ${postColumns}`;
    const [post] = yield* decodePosts(rows);
    return { post: post!, replyAuthor };
  });

  /**
   * The files a member lists on its post, as stored: each a regular file whose real path is inside
   * the member's real workspace. Containment is required because the server must not tell a
   * sandboxed agent about a file it cannot read itself.
   */
  const workspaceFiles = Effect.fn("SwarmService.workspaceFiles")(function* (
    threadId: ThreadId,
    named: ReadonlyArray<string>,
  ) {
    if (named.length === 0) return undefined;
    const { member, workspaceRoot } = yield* runningMember(threadId);
    const root = yield* memberRoot(member, workspaceRoot);
    const files = new Map<string, SwarmPostFile>();
    const realRoot = yield* fileSystem
      .realPath(root)
      .pipe(
        Effect.mapError(
          (cause) => new SwarmError({ reason: "invalid-file", subject: named[0], cause }),
        ),
      );
    const notInside = (directory: string, candidate: string) => {
      const relative = path.relative(directory, candidate);
      return (
        relative === "" ||
        relative === ".." ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative)
      );
    };
    for (const subject of named) {
      const refused = (cause?: unknown) =>
        new SwarmError({ reason: "invalid-file", subject, cause });
      const resolved = path.resolve(root, subject);
      // Touching a network path makes Windows sign in to its host as the server's user, so one
      // outside the workspace is refused before any filesystem call. A workspace on a share works.
      if (isNetworkPath(resolved) && notInside(path.resolve(root), resolved))
        return yield* refused();
      const real = yield* fileSystem.realPath(resolved).pipe(Effect.mapError(refused));
      if (notInside(realRoot, real)) return yield* refused();
      // Opened without following a link: the member can put one there after `realPath`, and a
      // link's target must not be described. Swapping a parent directory in step with each of the
      // open's own checks stays possible; no path-based check in Node closes that.
      const sizeBytes = yield* openMediaFile(real).pipe(
        Effect.map((file) => (file === null ? null : Number(file.info.size))),
        Effect.scoped,
        Effect.mapError(refused),
      );
      if (sizeBytes === null) return yield* refused();
      files.set(real, { path: real, name: path.basename(real), sizeBytes });
    }
    return Array.from(files.values());
  });

  /** Copies of a person's pending uploads that the swarm owns until it is deleted. */
  const claimUploads = Effect.fn("SwarmService.claimUploads")(function* (
    swarmId: SwarmId,
    uploads: ReadonlyArray<ChatAttachment>,
  ) {
    const claimedPaths: Array<string> = [];
    const attachments = yield* Effect.forEach(uploads, (upload) =>
      // One at a time, so a refusal names its file. The swarm's group id only names the copy.
      claimPendingAttachments({ threadId: swarmGroupId(swarmId), attachments: [upload] }).pipe(
        Effect.map((claimed) => {
          claimedPaths.push(...claimed.claimedPaths);
          return claimed.attachments[0] ?? upload;
        }),
        Effect.mapError(
          (cause) => new SwarmError({ reason: "invalid-file", subject: upload.name, cause }),
        ),
      ),
    ).pipe(
      Effect.onError(() => releaseClaimedAttachments(claimedPaths)),
      Effect.provideService(DocumentText.DocumentText, documents),
      Effect.provideService(ServerConfig.ServerConfig, config),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );
    return { attachments, claimedPaths };
  });

  const announce = Effect.fn("SwarmService.announce")(function* (input: {
    readonly swarmId: SwarmId;
    readonly projectId: ProjectId;
    readonly sender: WakeSender;
    readonly post: SwarmForumPost;
    readonly replyAuthor: string | undefined;
  }) {
    const { swarmId, sender, post } = input;
    yield* PubSub.publish(changes, { swarmId, event: { type: "post", post } });
    yield* operations.withLock(
      swarmId,
      Effect.gen(function* () {
        const members = yield* membersOf(swarmId);
        const handles = members.map((member) => member.handle);
        const addressed = wakeTargets({
          author: "member" in sender ? sender.member.handle : null,
          body: post.body,
          replyAuthor: input.replyAuthor,
          handles,
        });
        // A person who names nobody is talking to the whole swarm.
        const targets = "user" in sender && addressed.length === 0 ? handles : addressed;
        // The swarm may have stopped since the post was saved.
        const running =
          targets.length === 0
            ? []
            : yield* sql`SELECT id FROM swarms WHERE id = ${swarmId} AND status = 'running'`;
        if (running.length === 0) return;
        for (const target of members.filter((member) => targets.includes(member.handle)))
          yield* wake({ projectId: input.projectId, sender, target, post }).pipe(
            // The post stands; an unreachable member reads it on its next forum_read.
            Effect.catch((error) =>
              Effect.logWarning("swarm.wake-failed", { swarmId, handle: target.handle, error }),
            ),
          );
      }),
    );
  });

  const post: SwarmService["Service"]["post"] = Effect.fn("SwarmService.post")(function* (
    threadId,
    raw,
  ) {
    const input = yield* decodePostInput(raw);
    // Before the transaction, which should not wait on the disk.
    const files = yield* workspaceFiles(threadId, input.files ?? []);
    const stored = yield* Effect.gen(function* () {
      const { member, projectId } = yield* runningMember(threadId);
      return { member, projectId, ...(yield* savePost(member.swarmId, member, input, { files })) };
    }).pipe(sql.withTransaction);
    yield* announce({
      ...stored,
      swarmId: stored.member.swarmId,
      sender: { member: stored.member },
    });
    return { number: stored.post.number };
  }, Effect.mapError(storageError));

  /** The project of a swarm that takes a person's post: live and running. */
  const userPostProject = Effect.fn("SwarmService.userPostProject")(function* (swarmId: SwarmId) {
    const rows = yield* liveSwarm(swarmId);
    if (rows[0] === undefined) return yield* new SwarmError({ reason: "not-found" });
    if (rows[0].status === "stopped") return yield* new SwarmError({ reason: "resume-first" });
    return String(rows[0].projectId) as ProjectId;
  });

  const saveUserPost = Effect.fn("SwarmService.saveUserPost")(function* (
    swarmId: SwarmId,
    author: Person,
    input: Pick<SwarmForumPostInput, "body" | "replyTo">,
    uploads: ReadonlyArray<ChatAttachment>,
  ) {
    const projectId = yield* userPostProject(swarmId);
    return { projectId, ...(yield* savePost(swarmId, author, input, { uploads })) };
  }, sql.withTransaction);

  const postAsUser: SwarmService["Service"]["postAsUser"] = Effect.fn("SwarmService.postAsUser")(
    function* ({ swarmId, author, creationSource, ...raw }) {
      const input = yield* decodeUserPostInput(raw);
      const uploads = input.uploads ?? [];
      const refused = uploads.find(
        (upload, index) =>
          !attachmentIsPendingUpload(upload) ||
          // The direct-route size is for chat; a forum upload must work on every route.
          upload.sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES ||
          uploads.findIndex((other) => other.id === upload.id) !== index,
      );
      if (refused !== undefined)
        return yield* new SwarmError({ reason: "invalid-file", subject: refused.name });
      if (uploads.length > 0) {
        // What the insert checks again, first: a refused post copies nothing.
        yield* userPostProject(swarmId);
        yield* replyAuthorOf(swarmId, input.replyTo);
      }
      // Uninterruptible as a whole: an interrupt that lands during COMMIT is applied after the row
      // is stored, and an interruptible save would then exit as a failure and release the copies
      // the stored row names.
      const stored = yield* Effect.acquireUseRelease(
        claimUploads(swarmId, uploads),
        (claimed) => saveUserPost(swarmId, author, input, claimed.attachments),
        (claimed, exit) =>
          Exit.isSuccess(exit)
            ? Effect.void
            : releaseClaimedAttachments(claimed.claimedPaths).pipe(
                Effect.provideService(FileSystem.FileSystem, fileSystem),
              ),
      ).pipe(Effect.uninterruptible);
      yield* announce({ ...stored, swarmId, sender: { user: creationSource } });
      return { number: stored.post.number };
    },
    Effect.mapError(storageError),
  );

  const boardClaimColumns = sql`number, column_name AS "column", statement, ${boardAuthorColumns},
    created_at AS "createdAt", entered_seq AS "enteredSeq", changed_seq AS "changedSeq"`;

  /** Summaries of `claims`, in their order, from two more queries however many they are. */
  const summarize = Effect.fn("SwarmService.summarize")(function* (
    swarmId: SwarmId,
    claims: ReadonlyArray<BoardClaimRow>,
  ) {
    if (claims.length === 0) return [];
    const numbers = claims.map((claim) => claim.number);
    const evidence = yield* decodeBoardEvidenceCounts(
      yield* sql`SELECT claim_number AS "claimNumber", stance, COUNT(*) AS count,
          MAX(seq) AS "newestSeq"
        FROM swarm_board_evidence
        WHERE swarm_id = ${swarmId} AND ${sql.in("claim_number", numbers)}
        GROUP BY claim_number, stance`,
    );
    // Only the moves of each claim's current stay in its column, however long its history.
    const stayMoves = yield* decodeBoardStayMoves(
      yield* sql`SELECT claim_number AS "claimNumber", seq, m.author_kind AS "authorKind",
          m.author_handle AS "authorHandle", m.author_label AS "authorLabel",
          m.author_session AS "authorSession"
        FROM swarm_board_moves m
        JOIN swarm_board_claims c ON c.swarm_id = m.swarm_id AND c.number = claim_number
        WHERE m.swarm_id = ${swarmId} AND ${sql.in("claim_number", numbers)}
          AND seq >= c.entered_seq
        ORDER BY seq`,
    );
    return boardClaims(claims, evidence, stayMoves);
  });

  const boardList = Effect.fn("SwarmService.boardList")(function* (
    swarmId: SwarmId,
    column: SwarmBoardColumn | undefined,
    limit = SWARM_BOARD_MAX_CLAIMS,
  ) {
    const all = yield* summarize(
      swarmId,
      yield* decodeBoardClaimRows(
        yield* sql`SELECT ${boardClaimColumns} FROM swarm_board_claims
          WHERE swarm_id = ${swarmId} ORDER BY changed_seq DESC`,
      ),
    );
    const counts = { fact: 0, dubious: 0, false: 0 };
    for (const claim of all) counts[claim.column] += 1;
    const listed = column === undefined ? all : all.filter((claim) => claim.column === column);
    return { counts, claims: listed.slice(0, limit), more: listed.length > limit };
  });

  const claimDetail = Effect.fn("SwarmService.claimDetail")(function* (
    swarmId: SwarmId,
    number: number,
  ) {
    const rows = yield* decodeBoardClaimRows(
      yield* sql`SELECT ${boardClaimColumns} FROM swarm_board_claims
        WHERE swarm_id = ${swarmId} AND number = ${number}`,
    );
    const [claim] = yield* summarize(swarmId, rows);
    if (rows[0] === undefined || claim === undefined)
      return yield* new SwarmError({ reason: "claim-not-found" });
    const evidence = yield* decodeBoardEvidenceRows(
      yield* sql`SELECT ordinal, seq, stance, note, post_number AS post, file_path AS file, url,
          output, ${boardAuthorColumns}, created_at AS "createdAt"
        FROM swarm_board_evidence
        WHERE swarm_id = ${swarmId} AND claim_number = ${number} ORDER BY ordinal`,
    );
    const moves = yield* decodeBoardMoveRows(
      yield* sql`SELECT claim_number AS "claimNumber", seq, from_column AS "from",
          to_column AS "to", reason, ${boardAuthorColumns}, created_at AS "createdAt"
        FROM swarm_board_moves
        WHERE swarm_id = ${swarmId} AND claim_number = ${number}
        ORDER BY seq DESC LIMIT ${SWARM_BOARD_HISTORY_LIMIT}`,
    );
    return boardClaimDetail({
      claim,
      createdAt: rows[0].createdAt,
      evidence,
      moves: moves.toReversed(),
    });
  });

  const requireLiveSwarm = Effect.fn("SwarmService.requireLiveSwarm")(function* (swarmId: SwarmId) {
    const rows = yield* liveSwarm(swarmId);
    if (rows[0] === undefined) return yield* new SwarmError({ reason: "not-found" });
    return { workspaceRoot: String(rows[0].workspaceRoot) };
  });

  const read: SwarmService["Service"]["read"] = Effect.fn("SwarmService.read")(function* (
    threadId,
    input,
  ) {
    // `boardSeq` is read here, before the claims: a write that lands meanwhile has a higher seq
    // and is reported by the next read.
    const { member, status, workspaceRoot, boardSeq } = yield* memberOfThread(threadId);
    const after = input.after ?? member.lastReadNumber;
    const limit = input.limit ?? 50;
    const rows = yield* sql`SELECT ${postColumns} FROM swarm_forum_posts
        WHERE swarm_id = ${member.swarmId} AND number > ${after} ORDER BY number LIMIT ${limit + 1}`;
    const posts = yield* decodePosts(rows.slice(0, limit));
    const nextAfter = posts.at(-1)?.number ?? after;
    // The reader's own changes are included: leaving them out would let its later edit of a
    // claim hide a teammate's refutation of it.
    const changed =
      boardSeq === member.lastBoardSeq
        ? []
        : yield* summarize(
            member.swarmId,
            yield* decodeBoardClaimRows(
              yield* sql`SELECT ${boardClaimColumns} FROM swarm_board_claims
                WHERE swarm_id = ${member.swarmId} AND changed_seq > ${member.lastBoardSeq}
                  AND changed_seq <= ${boardSeq}
                ORDER BY changed_seq DESC LIMIT ${BOARD_CHANGES_LIMIT + 1}`,
            ),
          );
    yield* sql`UPDATE swarm_members SET last_read_number = MAX(last_read_number, ${nextAfter}),
          last_board_seq = MAX(last_board_seq, ${boardSeq})
        WHERE swarm_id = ${member.swarmId} AND handle = ${member.handle}`;
    const roster = yield* withStates(yield* membersOf(member.swarmId), workspaceRoot);
    return {
      you: member.handle,
      status,
      roster: roster.map((each) => ({
        handle: each.handle,
        model: each.modelSelection.model,
        state: each.state,
        ...(each.root === undefined ? {} : { root: each.root }),
      })),
      posts: posts.map(postForAgent),
      nextAfter,
      hasMore: rows.length > limit,
      ...(changed.length === 0
        ? {}
        : { boardChanges: changed.slice(0, BOARD_CHANGES_LIMIT).map(claimForAgent) }),
      ...(changed.length > BOARD_CHANGES_LIMIT ? { boardChangesMore: true } : {}),
    };
  }, Effect.mapError(storageError));

  const forumPage: SwarmService["Service"]["forumPage"] = Effect.fn("SwarmService.forumPage")(
    function* (input) {
      yield* requireLiveSwarm(input.swarmId);
      return yield* forumWindow(input.swarmId, input.limit ?? 100, input.before);
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(storageError),
  );

  const forumPageForAgent: SwarmService["Service"]["forumPageForAgent"] = (input) =>
    forumPage(input).pipe(
      Effect.map((page) => ({ posts: page.posts.map(postForAgent), hasMore: page.hasMore })),
    );

  const board: SwarmService["Service"]["board"] = Effect.fn("SwarmService.board")(
    function* (input) {
      yield* requireLiveSwarm(input.swarmId);
      return yield* boardList(input.swarmId, input.column, input.limit);
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(storageError),
  );

  const boardClaim: SwarmService["Service"]["boardClaim"] = Effect.fn("SwarmService.boardClaim")(
    function* (input) {
      yield* requireLiveSwarm(input.swarmId);
      return yield* claimDetail(input.swarmId, input.claim);
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(storageError),
  );

  const boardRead: SwarmService["Service"]["boardRead"] = Effect.fn("SwarmService.boardRead")(
    function* (threadId, input) {
      const { member } = yield* memberOfThread(threadId);
      if (input.claim !== undefined)
        return { claim: claimDetailForAgent(yield* claimDetail(member.swarmId, input.claim)) };
      const { counts, claims, more } = yield* boardList(
        member.swarmId,
        input.column,
        SWARM_BOARD_AGENT_PAGE,
      );
      return { counts, claims: claims.map(claimForAgent), ...(more ? { more } : {}) };
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(storageError),
  );

  /** Who is writing the board, where their relative paths start and which swarm it is. */
  const boardWriter = Effect.fn("SwarmService.boardWriter")(function* (
    caller:
      | { readonly threadId: ThreadId }
      | { readonly swarmId: SwarmId; readonly author: Person },
  ) {
    if ("threadId" in caller) {
      const { member, workspaceRoot } = yield* runningMember(caller.threadId);
      return { swarmId: member.swarmId, author: member, member, projectRoot: workspaceRoot };
    }
    // Also on a stopped swarm: a board edit wakes nobody.
    const { workspaceRoot } = yield* requireLiveSwarm(caller.swarmId);
    return { swarmId: caller.swarmId, author: caller.author, projectRoot: workspaceRoot };
  });

  /** The four author columns, in the order `boardAuthorColumns` reads them. */
  const boardAuthorValues = ({ author }: BoardWrite) =>
    "handle" in author
      ? sql`'agent', ${author.handle}, NULL, NULL`
      : sql`'user', '', ${author.label}, ${author.sessionId}`;

  /** The claim a write is about: the one it names, or a new one in `dubious`. */
  const writtenClaim = Effect.fn("SwarmService.writtenClaim")(function* (
    write: BoardWrite,
    input: {
      readonly claim?: number | undefined;
      readonly statement?: string | undefined;
      /** The number a new claim takes. */
      readonly nextNumber: number;
    },
  ) {
    const { swarmId, seq } = write;
    if (input.statement === undefined) {
      const rows = yield* sql`SELECT number, column_name AS "column", entered_seq AS "enteredSeq"
        FROM swarm_board_claims WHERE swarm_id = ${swarmId} AND number = ${input.claim ?? 0}`;
      if (rows[0] === undefined) return yield* new SwarmError({ reason: "claim-not-found" });
      return {
        number: Number(rows[0].number),
        column: rows[0].column as SwarmBoardColumn,
        enteredSeq: Number(rows[0].enteredSeq),
      };
    }
    const held = yield* sql`SELECT number, statement FROM swarm_board_claims
      WHERE swarm_id = ${swarmId}`;
    const key = statementKey(input.statement);
    const same = held.find((row) => statementKey(String(row.statement)) === key);
    if (same !== undefined)
      return yield* new SwarmError({ reason: "duplicate-claim", subject: String(same.number) });
    if (held.length >= SWARM_BOARD_MAX_CLAIMS)
      return yield* new SwarmError({ reason: "board-full" });
    yield* sql`INSERT INTO swarm_board_claims
        (swarm_id, number, column_name, statement, author_kind, author_handle, author_label,
          author_session, created_at, entered_seq, changed_seq)
      VALUES (${swarmId}, ${input.nextNumber}, 'dubious', ${input.statement},
        ${boardAuthorValues(write)}, ${write.createdAt}, ${seq}, ${seq})`;
    return { number: input.nextNumber, column: "dubious" as SwarmBoardColumn, enteredSeq: seq };
  });

  const addEvidence = Effect.fn("SwarmService.addEvidence")(function* (
    write: BoardWrite,
    claim: number,
    evidence: NonNullable<BoardWriteInput["evidence"]>,
    /** What a relative `file` is relative to. */
    root: string,
  ) {
    const { swarmId } = write;
    const cited = Array.from(new Set(evidence.flatMap((item) => item.post ?? [])));
    const posts =
      cited.length === 0
        ? []
        : yield* sql`SELECT number FROM swarm_forum_posts
            WHERE swarm_id = ${swarmId} AND ${sql.in("number", cited)}`;
    if (posts.length !== cited.length) return yield* new SwarmError({ reason: "invalid-evidence" });
    const held = yield* sql`SELECT stance, COUNT(*) AS count FROM swarm_board_evidence
      WHERE swarm_id = ${swarmId} AND claim_number = ${claim} GROUP BY stance`;
    for (const stance of ["supports", "opposes"] as const) {
      const added = evidence.filter((item) => item.stance === stance).length;
      const before = Number(held.find((row) => row.stance === stance)?.count ?? 0);
      if (added > 0 && before + added > SWARM_BOARD_MAX_EVIDENCE_PER_STANCE)
        return yield* new SwarmError({ reason: "evidence-full" });
    }
    // An item's number is never handed out again, so a remove names the item its sender saw even
    // after that item is gone and others were added. A refused write rolls the counter back.
    const [counter] = yield* sql`UPDATE swarm_board_claims
      SET evidence_numbers = evidence_numbers + ${evidence.length}
      WHERE swarm_id = ${swarmId} AND number = ${claim} RETURNING evidence_numbers AS last`;
    if (counter === undefined) return yield* new SwarmError({ reason: "claim-not-found" });
    const lastOrdinal = Number(counter.last) - evidence.length;
    for (const [index, item] of evidence.entries()) {
      const file = item.file === undefined ? undefined : splitFileLine(item.file);
      yield* sql`INSERT INTO swarm_board_evidence
          (swarm_id, claim_number, ordinal, seq, stance, note, post_number, file_path, url,
            output, author_kind, author_handle, author_label, author_session, created_at)
        VALUES (${swarmId}, ${claim}, ${lastOrdinal + index + 1}, ${write.seq}, ${item.stance},
          ${item.note}, ${item.post ?? null},
          ${file === undefined ? null : `${path.resolve(root, file.path)}${file.line}`},
          ${item.url ?? null}, ${item.output ?? null}, ${boardAuthorValues(write)},
          ${write.createdAt})`;
    }
  });

  /** Stores a move the board's rules allow. This call's evidence is stored first, so it counts. */
  const moveClaim = Effect.fn("SwarmService.moveClaim")(function* (
    write: BoardWrite,
    claim: { readonly number: number; readonly column: SwarmBoardColumn },
    move: NonNullable<BoardWriteInput["move"]>,
  ) {
    const { swarmId } = write;
    const agent = "handle" in write.author;
    if (move.from !== undefined && move.from !== claim.column)
      return yield* new SwarmError({ reason: "claim-changed" });
    const [last] = yield* sql`SELECT author_kind AS kind FROM swarm_board_moves
      WHERE swarm_id = ${swarmId} AND claim_number = ${claim.number} ORDER BY seq DESC LIMIT 1`;
    if (agent && last?.kind === "user" && claim.column !== "dubious")
      return yield* new SwarmError({ reason: "user-placed" });
    const needed = stanceFor(move.to);
    if (needed !== undefined) {
      // An agent returning a claim to a column it was moved out of needs evidence newer than
      // that move, which bounds a flip war by the evidence cap. People are exempt.
      const [left] =
        agent && move.to !== claim.column
          ? yield* sql`SELECT MAX(seq) AS seq FROM swarm_board_moves
              WHERE swarm_id = ${swarmId} AND claim_number = ${claim.number}
                AND from_column = ${move.to} AND to_column != ${move.to}`
          : [];
      const backing = yield* sql`SELECT 1 FROM swarm_board_evidence
        WHERE swarm_id = ${swarmId} AND claim_number = ${claim.number}
          AND stance = ${needed} AND seq > ${Number(left?.seq ?? 0)} LIMIT 1`;
      if (backing.length === 0) return yield* new SwarmError({ reason: "needs-evidence" });
    }
    // A move to the column the claim is in is stored like any other: it records a re-check.
    yield* sql`INSERT INTO swarm_board_moves
        (swarm_id, claim_number, seq, from_column, to_column, reason, author_kind,
          author_handle, author_label, author_session, created_at)
      VALUES (${swarmId}, ${claim.number}, ${write.seq}, ${claim.column}, ${move.to},
        ${move.reason}, ${boardAuthorValues(write)}, ${write.createdAt})`;
  });

  /** One board write's transaction: a claim, its evidence and its move under one new seq. */
  const storeBoardWrite = Effect.fn("SwarmService.storeBoardWrite")(function* (
    caller: Parameters<typeof boardWriter>[0],
    input: BoardWriteInput,
    root: string,
  ) {
    // Again, inside the transaction: the swarm may have stopped or gone since the caller was read.
    const { swarmId, author } = yield* boardWriter(caller);
    // A refusal below rolls both counters back, so a refused claim takes no number.
    const [counter] = yield* sql`UPDATE swarms SET board_seq = board_seq + 1,
        board_claims = board_claims + ${input.statement === undefined ? 0 : 1}
      WHERE id = ${swarmId} RETURNING board_seq AS seq, board_claims AS claims`;
    if (counter === undefined) return yield* new SwarmError({ reason: "not-found" });
    const write = { swarmId, seq: Number(counter.seq), createdAt: yield* now, author };
    const claim = yield* writtenClaim(write, { ...input, nextNumber: Number(counter.claims) });
    if (input.evidence?.length) yield* addEvidence(write, claim.number, input.evidence, root);
    if (input.move !== undefined) yield* moveClaim(write, claim, input.move);
    const column = input.move?.to ?? claim.column;
    const moved = column !== claim.column;
    const rows = yield* sql`UPDATE swarm_board_claims
      SET column_name = ${column}, entered_seq = ${moved ? write.seq : claim.enteredSeq},
        changed_seq = ${write.seq}
      WHERE swarm_id = ${swarmId} AND number = ${claim.number}
      RETURNING ${boardClaimColumns}`;
    const [summary] = yield* summarize(swarmId, yield* decodeBoardClaimRows(rows));
    if (summary === undefined) return yield* new SwarmError({ reason: "claim-not-found" });
    return { summary, from: moved ? claim.column : undefined };
  }, sql.withTransaction);

  const writeBoard = Effect.fn("SwarmService.writeBoard")(function* (
    caller: Parameters<typeof boardWriter>[0],
    raw: BoardWriteInput,
  ) {
    const writer = yield* boardWriter(caller);
    const input = yield* decodeBoardWrite(raw);
    const refusal = boardWriteRefusal(input);
    if (refusal !== undefined) return yield* new SwarmError({ reason: refusal });
    const { swarmId } = writer;
    const root =
      "member" in writer
        ? yield* memberRoot(writer.member, writer.projectRoot)
        : writer.projectRoot;
    return yield* boardWrites.withLock(
      swarmId,
      storeBoardWrite(caller, input, root).pipe(
        Effect.tap(({ summary }) =>
          PubSub.publish(boardChanges, { swarmId, event: { type: "claim", claim: summary } }),
        ),
        Effect.map(({ summary, from }) => ({
          claim: summary.number,
          column: summary.column,
          ...(from === undefined ? {} : { from }),
          ...(summary.contested ? { contested: true } : {}),
        })),
        // A stored write is always published: an interrupt during COMMIT must not skip the event.
        Effect.uninterruptible,
      ),
    );
  }, Effect.mapError(storageError));

  const boardWrite: SwarmService["Service"]["boardWrite"] = (threadId, input) =>
    writeBoard({ threadId }, input);

  const boardWriteAsUser: SwarmService["Service"]["boardWriteAsUser"] = ({
    swarmId,
    author,
    ...input
  }) => writeBoard({ swarmId, author }, input);

  const boardDelete: SwarmService["Service"]["boardDelete"] = Effect.fn("SwarmService.boardDelete")(
    function* ({ swarmId, claim: number, evidence: ordinal }) {
      const event = yield* Effect.gen(function* () {
        yield* requireLiveSwarm(swarmId);
        const [claim] = yield* decodeBoardClaimRows(
          yield* sql`SELECT ${boardClaimColumns} FROM swarm_board_claims
            WHERE swarm_id = ${swarmId} AND number = ${number}`,
        );
        if (claim === undefined) return yield* new SwarmError({ reason: "claim-not-found" });
        const bumpSeq = sql`UPDATE swarms SET board_seq = board_seq + 1
          WHERE id = ${swarmId} RETURNING board_seq AS seq`.pipe(
          Effect.map((rows) => Number(rows[0]?.seq)),
        );
        if (ordinal === undefined) {
          // The number is never handed out again: `board_claims` only rises.
          yield* sql`DELETE FROM swarm_board_claims
            WHERE swarm_id = ${swarmId} AND number = ${number}`;
          yield* bumpSeq;
          return { type: "removed" as const, number };
        }
        const held = yield* sql`SELECT ordinal, stance FROM swarm_board_evidence
          WHERE swarm_id = ${swarmId} AND claim_number = ${number}`;
        const item = held.find((row) => row.ordinal === ordinal);
        // Already removed, by this person's second tap or by someone else.
        if (item === undefined) return undefined;
        if (
          item.stance === stanceFor(claim.column) &&
          held.filter((row) => row.stance === item.stance).length === 1
        )
          return yield* new SwarmError({ reason: "last-evidence" });
        yield* sql`DELETE FROM swarm_board_evidence
          WHERE swarm_id = ${swarmId} AND claim_number = ${number} AND ordinal = ${ordinal}`;
        const changedSeq = yield* bumpSeq;
        yield* sql`UPDATE swarm_board_claims SET changed_seq = ${changedSeq}
          WHERE swarm_id = ${swarmId} AND number = ${number}`;
        const [summary] = yield* summarize(swarmId, [{ ...claim, changedSeq }]);
        return summary === undefined ? undefined : { type: "claim" as const, claim: summary };
      }).pipe(sql.withTransaction);
      if (event !== undefined) yield* PubSub.publish(boardChanges, { swarmId, event });
    },
    // As in `writeBoard`: what was stored is published.
    Effect.uninterruptible,
    (effect, input) => boardWrites.withLock(input.swarmId, effect),
    Effect.mapError(storageError),
  );

  const subscribeBoard: SwarmService["Service"]["subscribeBoard"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading, so a claim changed meanwhile is buffered rather than lost.
        const subscription = yield* PubSub.subscribe(boardChanges);
        const claims = yield* Effect.gen(function* () {
          yield* requireLiveSwarm(input.swarmId);
          return yield* summarize(
            input.swarmId,
            yield* decodeBoardClaimRows(
              yield* sql`SELECT ${boardClaimColumns} FROM swarm_board_claims
                WHERE swarm_id = ${input.swarmId} ORDER BY number`,
            ),
          );
        }).pipe(NodeSqliteClient.readOnly, Effect.mapError(storageError));
        return Stream.concat(
          Stream.make<Array<SwarmBoardEvent>>({ type: "snapshot", claims }),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((change) => change.swarmId === input.swarmId),
            Stream.map((change) => change.event),
            Stream.takeUntil((event) => event.type === "deleted"),
          ),
        );
      }),
    );

  const subscribeForum: SwarmService["Service"]["subscribeForum"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading, so a post saved meanwhile is buffered rather than lost.
        const subscription = yield* PubSub.subscribe(changes);
        const swarm = yield* get(input);
        const { workspaceRoot } = yield* requireLiveSwarm(input.swarmId).pipe(
          Effect.mapError(storageError),
        );
        const { posts } = yield* forumWindow(input.swarmId, SWARM_FORUM_SNAPSHOT_POSTS).pipe(
          Effect.mapError(storageError),
        );
        const newest = posts.at(-1)?.number ?? 0;
        const handleOf = new Map(swarm.members.map((member) => [member.threadId, member.handle]));
        const appended = Stream.fromSubscription(subscription).pipe(
          Stream.filter(
            (change) =>
              change.swarmId === input.swarmId &&
              (change.event.type !== "post" || change.event.post.number > newest),
          ),
          Stream.map((change) => change.event),
        );
        // Only the events that can change a member's state or root, so streamed text reads no
        // thread. A subagent's start and end reach its member's thread as `subagent.updated`, but
        // the count a shell reports comes from the member's subagent turn item and provider
        // thread, which commit after it.
        const memberChanges = threads.streamDomainEvents.pipe(
          Stream.mapError(storageError),
          Stream.filter(
            (event) =>
              handleOf.has(event.threadId) &&
              (event.type === "run.created" ||
                event.type === "run.updated" ||
                event.type === "runtime-request.updated" ||
                event.type === "subagent.updated" ||
                event.type === "provider-thread.updated" ||
                // A member's worktree is bound after its thread starts, often after the snapshot.
                event.type === "thread.metadata-updated" ||
                (event.type === "turn-item.updated" && event.payload.type === "subagent")),
          ),
          Stream.mapEffect((event) =>
            shellOf(event.threadId).pipe(
              Effect.map((shell) => ({
                handle: handleOf.get(event.threadId)!,
                ...memberViewOf(shell, workspaceRoot),
              })),
            ),
          ),
          Stream.mapAccum(
            () =>
              new Map<string, Pick<Swarm["members"][number], "state" | "root">>(
                swarm.members.map((member) => [member.handle, member]),
              ),
            (known, change) => {
              const held = known.get(change.handle);
              if (held?.state === change.state && held.root === change.root) return [known, []];
              known.set(change.handle, change);
              return [known, [{ type: "member" as const, ...change }]];
            },
          ),
        );
        return Stream.concat(
          Stream.make({ type: "snapshot" as const, swarm, posts }),
          Stream.merge(appended, memberChanges).pipe(
            Stream.takeUntil((event) => event.type === "deleted"),
          ),
        );
      }),
    );

  const subscribeDirectory: SwarmService["Service"]["subscribeDirectory"] = Stream.unwrap(
    Effect.gen(function* () {
      // Subscribe before reading, so a swarm started meanwhile is buffered rather than lost.
      const subscription = yield* PubSub.subscribe(directory);
      const swarms = yield* directoryEntries().pipe(Effect.mapError(storageError));
      return Stream.concat(
        Stream.make({ type: "snapshot" as const, swarms }),
        Stream.fromSubscription(subscription),
      );
    }),
  );

  return SwarmService.of({
    start,
    stop,
    delete: remove,
    resume,
    list,
    get,
    swarmOfThread,
    post,
    postAsUser,
    read,
    forumPage,
    forumPageForAgent,
    subscribeForum,
    board,
    boardClaim,
    boardRead,
    boardWrite,
    boardWriteAsUser,
    boardDelete,
    subscribeBoard,
    subscribeDirectory,
  });
});

export const layer = Layer.effect(SwarmService, make);
