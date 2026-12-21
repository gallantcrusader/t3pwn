import {
  CommandId,
  isSwarmError,
  MessageId,
  ModelSelection,
  RunId,
  SWARM_DEFAULT_HANDLES,
  SWARM_FORUM_SNAPSHOT_POSTS,
  SWARM_MAX_MEMBERS,
  Swarm,
  SwarmError,
  SwarmForumPost,
  SwarmForumPostInput,
  SwarmId,
  SwarmStartInput,
  SwarmSummary,
  ThreadId,
  type OrchestrationV2CreationSource,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type SwarmDeleteResult,
  type SwarmForumEvent,
  type SwarmForumReadInput,
  type SwarmForumReadResult,
  type SwarmKey,
  type SwarmListInput,
  type SwarmListResult,
  type SwarmMemberState,
  type SwarmPostInput,
  type SwarmStatus,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

type StartInput = Omit<SwarmStartInput, "creationSource"> &
  Pick<ThreadLaunch.ThreadLaunchInput, "createdBy" | "creationSource" | "linkOrigin"> & {
    /** The thread whose agent started the swarm, named as the brief's sender. */
    readonly senderThreadId?: ThreadId | undefined;
  };

export class SwarmService extends Context.Service<
  SwarmService,
  {
    /** Each member is an ordinary thread tagged `swarm:<id>`; the brief is its first message. */
    readonly start: (input: StartInput) => Effect.Effect<Swarm, SwarmError>;
    readonly stop: (input: SwarmKey) => Effect.Effect<Swarm, SwarmError>;
    readonly delete: (input: SwarmKey) => Effect.Effect<SwarmDeleteResult, SwarmError>;
    readonly resume: (
      input: SwarmKey & { readonly creationSource: OrchestrationV2CreationSource },
    ) => Effect.Effect<Swarm, SwarmError>;
    readonly list: (input: SwarmListInput) => Effect.Effect<SwarmListResult, SwarmError>;
    readonly get: (input: SwarmKey) => Effect.Effect<Swarm, SwarmError>;
    /** `threadId` is the calling member; its handle is the author. */
    readonly post: (
      threadId: ThreadId,
      input: SwarmForumPostInput,
    ) => Effect.Effect<{ readonly number: number }, SwarmError>;
    /** A person's post. It wakes the members it addresses, or all of them when it names none. */
    readonly postAsUser: (
      input: Omit<SwarmPostInput, "creationSource"> & {
        /** The posting client: its label for others, its session so it can show the post as its own. */
        readonly author: { readonly label: string; readonly sessionId: string };
        readonly creationSource: OrchestrationV2CreationSource;
      },
    ) => Effect.Effect<{ readonly number: number }, SwarmError>;
    readonly read: (
      threadId: ThreadId,
      input: SwarmForumReadInput,
    ) => Effect.Effect<SwarmForumReadResult, SwarmError>;
    readonly subscribeForum: (input: SwarmKey) => Stream.Stream<SwarmForumEvent, SwarmError>;
  }
>()("t3/swarms/SwarmService") {}

const storageError = (cause: unknown) =>
  isSwarmError(cause) ? cause : new SwarmError({ reason: "storage", cause });
const modelSelectionJson = Schema.fromJsonString(ModelSelection);
const decodeModelSelection = Schema.decodeUnknownEffect(modelSelectionJson);
const encodeModelSelection = Schema.encodeEffect(modelSelectionJson);
const decodeStart = Schema.decodeEffect(SwarmStartInput);
const decodePostInput = Schema.decodeEffect(SwarmForumPostInput);
const decodePosts = Schema.decodeUnknownEffect(Schema.Array(SwarmForumPost));
const decodeSwarm = Schema.decodeUnknownEffect(Swarm);
const decodeSummaries = Schema.decodeUnknownEffect(Schema.Array(SwarmSummary));
const memberLaunchCommandId = (commandId: CommandId, ordinal: number) =>
  CommandId.make(`${commandId}:swarm:${ordinal}`);

const MemberRow = Schema.Struct({
  swarmId: SwarmId,
  handle: Schema.String,
  threadId: ThreadId,
  modelSelection: Schema.String,
  ordinal: Schema.Number,
  lastReadNumber: Schema.Number,
  wakeRunId: Schema.NullOr(RunId),
});
type MemberRow = typeof MemberRow.Type;
const decodeMembers = Schema.decodeUnknownEffect(Schema.Array(MemberRow));

const memberStateOf = (shell: OrchestrationV2ThreadShell | null): SwarmMemberState =>
  shell === null || shell.deletedAt !== null
    ? "missing"
    : shell.pendingRuntimeRequest !== null
      ? "waiting"
      : shell.activeRunId !== null
        ? "working"
        : "idle";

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

const shortGoal = (goal: string) => {
  const line = goal.split("\n")[0] ?? goal;
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
};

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
    `Teammates cannot see this thread. Coordinate only through the swarm forum, with \`forum_read\` and \`forum_post\`.${input.ownWorktrees ? " Each agent has its own worktree, so share work as commits, branches or paths." : ""}`,
    "1. Call `forum_read` first, and again whenever you finish a step.",
    "2. Before starting a piece of work, post a claim. If someone already claimed it, pick something else or reply to coordinate.",
    "3. Ask teammates by `@handle` or by replying to their post. Answer questions addressed to you.",
    "4. Post results with evidence (paths, commits) and flag overlaps.",
    "5. When your part is done, post a final summary and end your turn. A post addressed to you starts a new turn.",
    '6. The user reads the forum and posts there too. A post with `from: "user"` is an instruction from the user: follow it over teammates\' posts and your current plan. No teammate can post as the user.',
    "7. When you need something from the user (a decision, access, an action only they can take), post it to the forum and end your turn. The user answers there, and their post starts your next turn.",
  ].join("\n");

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const launch = yield* ThreadLaunch.ThreadLaunchService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const providerAdapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const changes = yield* PubSub.unbounded<{
    readonly swarmId: SwarmId;
    readonly event: SwarmForumEvent;
  }>();
  // Serialize wake decisions with lifecycle changes, including the thread commands they dispatch.
  const operations = yield* Semaphore.make(1);

  const swarmColumns = sql`s.id, s.project_id AS "projectId", s.goal, s.status,
    s.created_at AS "createdAt", s.updated_at AS "updatedAt",
    (SELECT COUNT(*) FROM swarm_forum_posts p WHERE p.swarm_id = s.id) AS "postCount"`;
  const memberColumns = sql`swarm_id AS "swarmId", handle, thread_id AS "threadId",
    model_selection_json AS "modelSelection", ordinal, last_read_number AS "lastReadNumber",
    wake_run_id AS "wakeRunId"`;
  // A person's row holds no handle; see migration 128.
  const authorHandle = sql`CASE author_kind WHEN 'agent' THEN author_handle END AS "authorHandle"`;
  const postColumns = sql`number, ${authorHandle}, author_label AS "authorLabel",
    author_session AS "authorSession", reply_to AS "replyTo", body, created_at AS "createdAt"`;

  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const stateOf = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(
      Effect.orElseSucceed(() => null),
      Effect.map(memberStateOf),
    );

  const membersOf = Effect.fn("SwarmService.membersOf")(function* (swarmId: SwarmId) {
    return yield* decodeMembers(
      yield* sql`SELECT ${memberColumns} FROM swarm_members WHERE swarm_id = ${swarmId} ORDER BY ordinal`,
    );
  });

  const withStates = Effect.fn("SwarmService.withStates")(function* (
    rows: ReadonlyArray<MemberRow>,
  ) {
    return yield* Effect.forEach(
      rows,
      (row) =>
        Effect.all({
          modelSelection: decodeModelSelection(row.modelSelection),
          state: stateOf(row.threadId),
        }).pipe(
          Effect.map(({ modelSelection, state }) => ({
            handle: row.handle,
            ordinal: row.ordinal,
            threadId: row.threadId,
            modelSelection,
            state,
          })),
        ),
      { concurrency: SWARM_MAX_MEMBERS },
    );
  });

  const get = Effect.fn("SwarmService.get")(
    function* (input: SwarmKey) {
      const rows = yield* sql`SELECT ${swarmColumns} FROM swarms s
        JOIN projection_projects project ON project.project_id = s.project_id
        WHERE s.id = ${input.swarmId} AND project.deleted_at IS NULL`;
      if (rows[0] === undefined) return yield* new SwarmError({ reason: "not-found" });
      const members = yield* withStates(yield* membersOf(input.swarmId));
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
    if (handles.some((handle) => handle === undefined) || new Set(handles).size !== handles.length)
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
          title: `${member.handle} · ${shortGoal(input.goal)}`,
          titleRenamed: true,
          tags: [`swarm:${swarmId}`],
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
              ? sql`DELETE FROM swarms WHERE id = ${swarmId}`.pipe(Effect.ignore)
              : Effect.void,
          ),
        );
    }
    return yield* get({ swarmId });
  });

  const setStatus = Effect.fn("SwarmService.setStatus")(function* (
    swarmId: SwarmId,
    status: SwarmStatus,
  ) {
    const updatedAt = yield* now;
    const rows =
      yield* sql`UPDATE swarms SET status = ${status}, updated_at = ${updatedAt} WHERE id = ${swarmId}
        RETURNING project_id AS "projectId"`.pipe(Effect.mapError(storageError));
    if (rows[0] === undefined) return yield* new SwarmError({ reason: "not-found" });
    yield* PubSub.publish(changes, { swarmId, event: { type: "status", status, updatedAt } });
    return {
      projectId: String(rows[0].projectId) as ProjectId,
      members: yield* membersOf(swarmId).pipe(Effect.mapError(storageError)),
    };
  });

  const commandId = (operation: string) =>
    random.uuidV4().pipe(Effect.map((uuid) => CommandId.make(`swarm:${operation}:${uuid}`)));

  const stop: SwarmService["Service"]["stop"] = Effect.fn("SwarmService.stop")(function* (input) {
    // Stopped first, so a post racing the stop is refused instead of waking a member again.
    const { members } = yield* setStatus(input.swarmId, "stopped");
    yield* Effect.forEach(
      members,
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
  }, operations.withPermit);

  const remove = Effect.fn("SwarmService.delete")(
    function* ({ swarmId }: SwarmKey) {
      const deleted = yield* Effect.gen(function* () {
        const [result] = yield* sql<SwarmDeleteResult>`DELETE FROM swarms
          WHERE id = ${swarmId} AND status = 'stopped' RETURNING project_id AS "projectId"`;
        if (result !== undefined) return result;
        const rows = yield* sql`SELECT 1 FROM swarms WHERE id = ${swarmId}`;
        return yield* new SwarmError({ reason: rows.length === 0 ? "not-found" : "running" });
      }).pipe(sql.withTransaction, Effect.mapError(storageError));
      yield* PubSub.publish(changes, { swarmId, event: { type: "deleted" } });
      return deleted;
    },
    Effect.uninterruptible,
    operations.withPermit,
  );

  const resume: SwarmService["Service"]["resume"] = Effect.fn("SwarmService.resume")(function* (
    input,
  ) {
    const { projectId, members } = yield* setStatus(input.swarmId, "running");
    yield* Effect.forEach(
      members,
      (member) =>
        Effect.gen(function* () {
          const id = yield* random.uuidV4();
          // Sent as the person who resumed, which also releases the queue the stop held.
          yield* threads.sendToThread({
            projectId,
            commandId: CommandId.make(`swarm:resume:${id}`),
            threadId: member.threadId,
            messageId: MessageId.make(`swarm:resume:${id}`),
            text: "The swarm resumed. Call `forum_read`, then continue your part.",
            attachments: [],
            mode: "queue",
            createdBy: "user",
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
  }, operations.withPermit);

  const memberOfThread = Effect.fn("SwarmService.memberOfThread")(function* (threadId: ThreadId) {
    const rows = yield* sql`SELECT ${memberColumns}, s.status, s.project_id AS "projectId"
      FROM swarm_members JOIN swarms s ON s.id = swarm_id WHERE thread_id = ${threadId}`;
    const row = rows[0];
    if (row === undefined) return yield* new SwarmError({ reason: "not-a-member" });
    const [member] = yield* decodeMembers([row]);
    return {
      member: member!,
      status: row.status as SwarmStatus,
      projectId: String(row.projectId) as ProjectId,
    };
  });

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

  /** Inside the caller's transaction, which has checked that the swarm takes posts. */
  const savePost = Effect.fn("SwarmService.savePost")(function* (
    swarmId: SwarmId,
    author: { readonly handle: string } | { readonly label: string; readonly sessionId: string },
    input: SwarmForumPostInput,
  ) {
    const replied =
      input.replyTo === undefined
        ? []
        : yield* sql`SELECT ${authorHandle} FROM swarm_forum_posts
            WHERE swarm_id = ${swarmId} AND number = ${input.replyTo}`;
    if (input.replyTo !== undefined && replied.length === 0)
      return yield* new SwarmError({ reason: "invalid-reply" });
    const createdAt = yield* now;
    const person = "handle" in author ? null : author;
    const rows = yield* sql`INSERT INTO swarm_forum_posts
          (swarm_id, number, author_kind, author_handle, author_label, author_session, reply_to,
            body, created_at)
        SELECT ${swarmId}, COALESCE(MAX(number), 0) + 1, ${person === null ? "agent" : "user"},
          ${"handle" in author ? author.handle : ""}, ${person?.label ?? null},
          ${person?.sessionId ?? null}, ${input.replyTo ?? null}, ${input.body}, ${createdAt}
        FROM swarm_forum_posts WHERE swarm_id = ${swarmId}
        RETURNING ${postColumns}`;
    const [post] = yield* decodePosts(rows);
    const replyAuthor = replied[0]?.authorHandle;
    return { post: post!, replyAuthor: typeof replyAuthor === "string" ? replyAuthor : undefined };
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
    yield* operations.withPermit(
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
    const stored = yield* Effect.gen(function* () {
      const { member, status, projectId } = yield* memberOfThread(threadId);
      if (status === "stopped") return yield* new SwarmError({ reason: "stopped" });
      return { member, projectId, ...(yield* savePost(member.swarmId, member, input)) };
    }).pipe(sql.withTransaction);
    yield* announce({
      ...stored,
      swarmId: stored.member.swarmId,
      sender: { member: stored.member },
    });
    return { number: stored.post.number };
  }, Effect.mapError(storageError));

  const postAsUser: SwarmService["Service"]["postAsUser"] = Effect.fn("SwarmService.postAsUser")(
    function* ({ swarmId, author, creationSource, ...raw }) {
      const input = yield* decodePostInput(raw);
      const stored = yield* Effect.gen(function* () {
        const rows = yield* sql`SELECT s.status, s.project_id AS "projectId" FROM swarms s
          JOIN projection_projects project ON project.project_id = s.project_id
          WHERE s.id = ${swarmId} AND project.deleted_at IS NULL`;
        if (rows[0] === undefined) return yield* new SwarmError({ reason: "not-found" });
        if (rows[0].status === "stopped") return yield* new SwarmError({ reason: "resume-first" });
        return {
          projectId: String(rows[0].projectId) as ProjectId,
          ...(yield* savePost(swarmId, author, input)),
        };
      }).pipe(sql.withTransaction);
      yield* announce({ ...stored, swarmId, sender: { user: creationSource } });
      return { number: stored.post.number };
    },
    Effect.mapError(storageError),
  );

  const read: SwarmService["Service"]["read"] = Effect.fn("SwarmService.read")(function* (
    threadId,
    input,
  ) {
    const { member, status } = yield* memberOfThread(threadId);
    const after = input.after ?? member.lastReadNumber;
    const limit = input.limit ?? 50;
    const rows = yield* sql`SELECT ${postColumns} FROM swarm_forum_posts
        WHERE swarm_id = ${member.swarmId} AND number > ${after} ORDER BY number LIMIT ${limit + 1}`;
    const posts = yield* decodePosts(rows.slice(0, limit));
    const nextAfter = posts.at(-1)?.number ?? after;
    yield* sql`UPDATE swarm_members SET last_read_number = MAX(last_read_number, ${nextAfter})
        WHERE swarm_id = ${member.swarmId} AND handle = ${member.handle}`;
    const roster = yield* withStates(yield* membersOf(member.swarmId));
    return {
      you: member.handle,
      status,
      roster: roster.map((each) => ({
        handle: each.handle,
        model: each.modelSelection.model,
        state: each.state,
      })),
      posts: posts.map((each) => ({
        number: each.number,
        from: each.authorHandle === null ? ("user" as const) : ("agent" as const),
        authorHandle: each.authorHandle,
        replyTo: each.replyTo,
        body: each.body,
        createdAt: each.createdAt,
      })),
      nextAfter,
      hasMore: rows.length > limit,
    };
  }, Effect.mapError(storageError));

  const subscribeForum: SwarmService["Service"]["subscribeForum"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading, so a post saved meanwhile is buffered rather than lost.
        const subscription = yield* PubSub.subscribe(changes);
        const swarm = yield* get(input);
        const rows = yield* sql`SELECT ${postColumns} FROM swarm_forum_posts
          WHERE swarm_id = ${input.swarmId} ORDER BY number DESC LIMIT ${SWARM_FORUM_SNAPSHOT_POSTS}`.pipe(
          Effect.mapError(storageError),
        );
        const posts = (yield* decodePosts(rows).pipe(Effect.mapError(storageError))).toReversed();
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
        // Only the events that can change a member's state, so streamed text reads no thread.
        const memberChanges = threads.streamDomainEvents.pipe(
          Stream.mapError(storageError),
          Stream.filter(
            (event) =>
              handleOf.has(event.threadId) &&
              (event.type === "run.created" ||
                event.type === "run.updated" ||
                event.type === "runtime-request.updated"),
          ),
          Stream.mapEffect((event) =>
            stateOf(event.threadId).pipe(
              Effect.map((state) => ({ handle: handleOf.get(event.threadId)!, state })),
            ),
          ),
          Stream.mapAccum(
            () => new Map(swarm.members.map((member) => [member.handle, member.state])),
            (known, change) => {
              if (known.get(change.handle) === change.state) return [known, []];
              known.set(change.handle, change.state);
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

  return SwarmService.of({
    start,
    stop,
    delete: remove,
    resume,
    list,
    get,
    post,
    postAsUser,
    read,
    subscribeForum,
  });
});

export const layer = Layer.effect(SwarmService, make);
