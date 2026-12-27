// oxlint-disable t3code/no-mock-soup-in-tests -- These suites double provider/thread/network services while running the tested service on real SQLite; Story.make would require unrelated runtime layers.
import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type SwarmId } from "@t3tools/contracts/swarm";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as Tool from "effect/ai/Tool";
import * as ServerConfig from "../../../config.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { runMigrations } from "../../../persistence/Migrations.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as Swarms from "../../../swarms/SwarmService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as Testkit from "../../McpToolAccess.testkit.ts";
import * as Handlers from "./handlers.ts";
import { SwarmToolkit } from "./tools.ts";

it("decodes forum, board and swarm inputs and rejects oversized posts, claims and rosters", () => {
  const post = Schema.decodeUnknownSync(SwarmToolkit.tools.forum_post.parametersSchema);
  expect(post({ body: "  Claiming the lexer.  ", replyTo: 3 })).toEqual({
    body: "Claiming the lexer.",
    replyTo: 3,
  });
  for (const input of [
    { body: " " },
    { body: "x".repeat(8193) },
    { body: "x", replyTo: 0 },
    { body: "x", files: Array.from({ length: 9 }, (_, index) => `out/${index}.log`) },
  ])
    expect(() => post(input)).toThrow();
  const boardWrite = Schema.decodeUnknownSync(
    SwarmToolkit.tools.swarm_board_write.parametersSchema,
  );
  const evidence = { stance: "supports", note: "The grammar tests pass.", post: 1 };
  expect(
    boardWrite({
      statement: "  The lexer accepts trailing commas.  ",
      evidence: Array.from({ length: 5 }, () => evidence),
      move: { to: "fact", reason: " Ran the grammar tests. " },
    }),
  ).toMatchObject({
    statement: "The lexer accepts trailing commas.",
    move: { to: "fact", reason: "Ran the grammar tests." },
  });
  for (const input of [
    { statement: "x".repeat(301) },
    { claim: 1, evidence: Array.from({ length: 6 }, () => evidence) },
    { claim: 1, evidence: [{ ...evidence, url: "file:///etc/passwd" }] },
    { claim: 1, move: { to: "fact" } },
  ])
    expect(() => boardWrite(input)).toThrow();
  const boardRead = Schema.decodeUnknownSync(SwarmToolkit.tools.swarm_board_read.parametersSchema);
  expect(boardRead({ claim: 3, column: "false" })).toEqual({ claim: 3, column: "false" });
  for (const input of [{ claim: 0 }, { column: "true" }]) expect(() => boardRead(input)).toThrow();
  const read = Schema.decodeUnknownSync(SwarmToolkit.tools.forum_read.parametersSchema);
  expect(read({})).toEqual({});
  for (const input of [{ limit: 201 }, { after: -1 }]) expect(() => read(input)).toThrow();
  const start = Schema.decodeUnknownSync(SwarmToolkit.tools.swarm_start.parametersSchema);
  expect(start({ goal: "Ship it", members: [{}, { handle: "rex" }] }).members).toHaveLength(2);
  for (const input of [
    { goal: "Ship it", members: [] },
    { goal: "Ship it", members: Array.from({ length: 9 }, () => ({})) },
    { goal: "Ship it", members: [{ handle: "Not A Handle" }] },
    { goal: " ", members: [{}] },
  ])
    expect(() => start(input)).toThrow();
  const swarmRead = Schema.decodeUnknownSync(SwarmToolkit.tools.swarm_read.parametersSchema);
  expect(swarmRead({})).toEqual({});
  for (const input of [{ swarmId: " " }, { before: 0 }, { limit: 201 }, { claim: 0 }])
    expect(() => swarmRead(input)).toThrow();
  const control = Schema.decodeUnknownSync(SwarmToolkit.tools.swarm_control.parametersSchema);
  expect(control({ swarmId: "swarm-1", action: "resume" }).action).toBe("resume");
  for (const input of [{ action: "stop" }, { swarmId: "swarm-1", action: "pause" }])
    expect(() => control(input)).toThrow();
  for (const tool of Object.values(SwarmToolkit.tools))
    expect(Tool.getJsonSchema(tool).type).toBe("object");
});

it.effect(
  "posts and writes the board as the calling member, refuses threads outside a swarm and starts swarms within the caller's modes",
  () => {
    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const sent: Array<ThreadManagement.ThreadManagementSendInput> = [];
    const stopped: Array<ThreadId> = [];
    const orchestrator = ThreadId.make("thread:orchestrator");
    const supervised = ThreadId.make("thread:supervised");
    const stranger = ThreadId.make("thread:stranger");
    const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (threadId) =>
        Effect.succeed({
          ...Testkit.liveThreadShell(
            threadId,
            threadId === supervised ? { runtimeMode: "approval-required" } : {},
          ),
          ...(threadId === stranger ? { projectId: ProjectId.make("project:other") } : {}),
        }),
      // The person's post below wakes the members.
      sendToThread: (input) =>
        Effect.sync(() => {
          sent.push(input);
          return {
            run: { id: RunId.make("run-wake") },
            delivery: "queued",
          } as ThreadManagement.ThreadManagementSendResult;
        }),
      dispatch: (command) =>
        Effect.sync(() => {
          if (command.type === "thread.stop") stopped.push(command.threadId);
          return { sequence: 0, storedEvents: [] } as never;
        }),
    });
    const scopeFor = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
      environmentId: EnvironmentId.make("swarm-test"),
      requestNamespace: "swarm-test",
      issuedAt: 0,
      capabilities: new Set(["orchestration"]),
      client: undefined,
      thread: {
        threadId,
        providerSessionId: "session",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
    });
    return Effect.scoped(
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;
        const projectId = Testkit.liveThreadShell(orchestrator).projectId;
        yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
          VALUES (${projectId}, 'App', '/acme/app', '[]', '2026-01-01', '2026-01-01')`;
        const swarms = yield* Swarms.SwarmService;
        const call = Effect.fn("test.call")(function* (
          scope: McpInvocationContext.McpInvocationScope,
          name: keyof typeof SwarmToolkit.tools,
          input: unknown,
        ) {
          const dependencies = Layer.mergeAll(
            Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
            Layer.succeed(Swarms.SwarmService, swarms),
            threads,
            Layer.mock(PeerForwarding.PeerForwarding)({}),
            NodeCrypto.layer,
          );
          const toolkit = yield* SwarmToolkit.pipe(
            Effect.provide(
              McpToolAccess.HandlersLayer.layer(Handlers.layer).pipe(Layer.provide(dependencies)),
            ),
          );
          const parts = yield* toolkit
            .handle(name, input as never)
            .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
          return parts.at(-1)?.result;
        });

        for (const [tool, input] of [
          ["forum_read", {}],
          ["forum_post", { body: "Hi" }],
          ["swarm_board_read", {}],
          ["swarm_board_write", { statement: "The lexer accepts trailing commas." }],
        ] as const)
          expect(yield* call(scopeFor(orchestrator), tool, input), tool).toMatchObject({
            code: "invalid_request",
            message: "This thread is not in a swarm.",
          });

        const startedSwarm = yield* call(scopeFor(orchestrator), "swarm_start", {
          goal: "Port the parser.",
          members: [{}, { handle: "rex" }],
          workspaceStrategy: { type: "root" },
        });
        expect(startedSwarm).toMatchObject({
          members: [
            { handle: "ada", threadId: launched[0]?.threadId },
            { handle: "rex", threadId: launched[1]?.threadId },
          ],
        });
        expect(launched[1]).toMatchObject({
          projectId,
          modelSelection: Testkit.liveThreadShell(orchestrator).modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          createdBy: "agent",
          creationSource: "mcp",
          initialMessage: { senderThreadId: orchestrator },
        });

        const ada = scopeFor(launched[0]!.threadId!);
        expect(yield* call(ada, "forum_post", { body: "Claiming the lexer." })).toEqual({
          number: 1,
        });
        yield* swarms.postAsUser({
          swarmId: (startedSwarm as { readonly swarmId: SwarmId }).swarmId,
          body: "Use grammar version 2.",
          author: { label: "Chrome on macOS", sessionId: "session" },
          creationSource: "web",
        });
        const { swarmId } = startedSwarm as { readonly swarmId: SwarmId };
        const rex = scopeFor(launched[1]!.threadId!);
        const checked = {
          stance: "supports",
          note: "The grammar tests pass.",
          output: "$ vp test run lexer\n64 passed",
        };
        const moved = { to: "fact", reason: "Ran the grammar tests." };
        // ada ran the check, so one call adds the claim, its evidence and the move.
        expect(
          yield* call(ada, "swarm_board_write", {
            statement: "The lexer accepts trailing commas.",
            evidence: [checked],
            move: moved,
          }),
        ).toEqual({ claim: 1, column: "fact", from: "dubious" });
        expect(yield* call(ada, "swarm_board_write", { claim: 1 })).toMatchObject({
          code: "invalid_request",
          message: "Pass `statement` for a new claim, or `claim` with `evidence` or `move`.",
        });
        const claim = {
          claim: 1,
          column: "fact",
          statement: "The lexer accepts trailing commas.",
          by: "ada",
          supporting: 1,
          checkedBy: ["ada"],
        };
        const board = { counts: { fact: 1, dubious: 0, false: 0 }, claims: [claim] };
        expect(yield* call(rex, "swarm_board_read", {})).toEqual(board);
        // The thread that started the swarm is no member. It follows the swarm without a cursor.
        expect(yield* call(scopeFor(orchestrator), "swarm_read", {})).toEqual({
          swarms: [
            { swarmId, title: "Port the parser.", status: "running", memberCount: 2, postCount: 2 },
          ],
        });
        expect(yield* call(scopeFor(orchestrator), "swarm_read", { swarmId, limit: 1 })).toEqual({
          goal: "Port the parser.",
          status: "running",
          roster: [
            {
              handle: "ada",
              threadId: launched[0]!.threadId,
              link: expect.stringContaining(launched[0]!.threadId!),
              model: "gpt-5",
              state: "working",
              root: "/acme/app",
            },
            expect.objectContaining({ handle: "rex" }),
          ],
          posts: [
            {
              number: 2,
              from: "user",
              authorHandle: null,
              replyTo: null,
              body: "Use grammar version 2.",
              createdAt: expect.any(String),
            },
          ],
          hasMore: true,
          board,
        });
        const older = yield* call(scopeFor(orchestrator), "swarm_read", { swarmId, before: 2 });
        expect(older).toMatchObject({
          posts: [{ number: 1, from: "agent", authorHandle: "ada" }],
          hasMore: false,
        });
        expect(older).not.toHaveProperty("board");
        expect(yield* call(scopeFor(orchestrator), "swarm_read", { swarmId, claim: 1 })).toEqual({
          claim: {
            ...claim,
            evidence: [{ n: 1, by: "ada", ...checked, createdAt: expect.any(String) }],
            history: [{ from: "dubious", by: "ada", ...moved, at: expect.any(String) }],
          },
        });
        expect(yield* call(rex, "forum_read", {})).toEqual({
          you: "rex",
          status: "running",
          roster: expect.any(Array),
          posts: [
            {
              number: 1,
              from: "agent",
              authorHandle: "ada",
              replyTo: null,
              body: "Claiming the lexer.",
              createdAt: expect.any(String),
            },
            {
              number: 2,
              from: "user",
              authorHandle: null,
              replyTo: null,
              body: "Use grammar version 2.",
              createdAt: expect.any(String),
            },
          ],
          nextAfter: 2,
          hasMore: false,
          boardChanges: [claim],
        });

        // A caller cannot hand its members broader modes than its own.
        expect(
          yield* call(scopeFor(supervised), "swarm_start", {
            goal: "Port the parser.",
            members: [{}],
            runtimeMode: "full-access",
          }),
        ).toMatchObject({ code: "runtime_mode_escalation_denied" });
        yield* call(scopeFor(supervised), "swarm_start", { goal: "Port it.", members: [{}] });
        expect(launched.at(-1)).toMatchObject({ runtimeMode: "approval-required" });

        const outside = {
          ...scopeFor(orchestrator),
          thread: undefined,
          client: { sessionId: "reader", label: "Reader", access: "read-only" as const },
        };
        expect(
          yield* call(outside, "swarm_start", { goal: "Ship", members: [{}], projectId }),
        ).toMatchObject({ code: "capability_denied" });
        for (const [tool, input] of [
          ["forum_read", {}],
          ["swarm_board_read", {}],
          ["swarm_board_write", { claim: 1, evidence: [checked] }],
        ] as const)
          expect(yield* call(outside, tool, input), tool).toMatchObject({
            code: "thread_credential_required",
          });
        expect(yield* call(outside, "swarm_read", { swarmId })).toMatchObject({
          status: "running",
        });
        // Only a caller that may act in the swarm's project and environment controls it.
        const control = (
          scope: McpInvocationContext.McpInvocationScope,
          action: "stop" | "resume" | "delete",
        ) => call(scope, "swarm_control", { swarmId, action });
        expect(yield* control(outside, "stop")).toMatchObject({ code: "capability_denied" });
        for (const [tool, input] of [
          ["swarm_start", { goal: "Ship", members: [{}], projectId }],
          ["swarm_read", { swarmId }],
          ["swarm_read", { projectId }],
          ["swarm_control", { swarmId, action: "stop" }],
        ] as const)
          expect(yield* call(scopeFor(stranger), tool, input)).toMatchObject({
            message: "Use a swarm from this thread's project.",
          });
        expect(
          yield* control(
            {
              ...outside,
              client: {
                sessionId: "peer",
                label: "Peer",
                access: "approval-required",
                linked: true,
              },
            },
            "stop",
          ),
        ).toMatchObject({ message: expect.stringContaining("control a swarm here") });
        // Nor one approved below a member's modes, which could not stop or wake that thread itself.
        const narrow = { ...outside.client, access: "approval-required" as const };
        for (const action of ["stop", "resume", "delete"] as const)
          expect(yield* control({ ...outside, client: narrow }, action)).toMatchObject({
            code: "runtime_mode_escalation_denied",
          });
        expect(stopped).toEqual([]);
        expect(yield* control(scopeFor(orchestrator), "delete")).toMatchObject({
          message: "Stop the swarm before deleting it.",
        });
        expect(yield* control(scopeFor(orchestrator), "stop")).toEqual({
          swarmId,
          status: "stopped",
        });
        expect(stopped.toSorted()).toEqual(
          launched
            .slice(0, 2)
            .map((each) => each.threadId)
            .toSorted(),
        );
        // The agent resumed it, so the members' message is the agent's, never the person's.
        sent.length = 0;
        expect(yield* control(scopeFor(orchestrator), "resume")).toEqual({
          swarmId,
          status: "running",
        });
        expect(sent).toMatchObject([
          { createdBy: "agent", creationSource: "mcp" },
          { createdBy: "agent", creationSource: "mcp" },
        ]);
        yield* control(scopeFor(orchestrator), "stop");
        expect(yield* control(scopeFor(orchestrator), "delete")).toEqual({
          swarmId,
          status: "deleted",
        });
        expect((yield* swarms.list({ projectId })).swarms).toHaveLength(1);
      }),
    ).pipe(
      Effect.provide(
        Swarms.layer.pipe(
          Layer.provide(threads),
          Layer.provide(
            Layer.mock(ThreadLaunch.ThreadLaunchService)({
              launch: (input) =>
                Effect.sync(() => {
                  launched.push(input);
                  return {
                    threadId: input.threadId!,
                    resumed: false,
                  } as ThreadLaunch.ThreadLaunchResult;
                }),
            }),
          ),
          Layer.provide(
            Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
              list: () => Effect.succeed([ProviderInstanceId.make("codex")]),
            }),
          ),
          Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(
            DocumentText.layer.pipe(
              Layer.provideMerge(
                ServerConfig.layerTest(process.cwd(), { prefix: "t3-swarm-tools-test-" }),
              ),
              Layer.provideMerge(NodeServices.layer),
            ),
          ),
        ),
      ),
    );
  },
);
