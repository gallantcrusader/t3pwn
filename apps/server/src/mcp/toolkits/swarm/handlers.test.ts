// oxlint-disable t3code/no-mock-soup-in-tests -- These suites double provider/thread/network services while running the tested service on real SQLite; Story.make would require unrelated runtime layers.
import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type SwarmId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { Tool } from "effect/ai";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { runMigrations } from "../../../persistence/Migrations.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as Swarms from "../../../swarms/SwarmService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as Testkit from "../../McpToolAccess.testkit.ts";
import * as Handlers from "./handlers.ts";
import { SwarmToolkit } from "./tools.ts";

it("decodes forum and swarm inputs and rejects oversized posts and rosters", () => {
  const post = Schema.decodeUnknownSync(SwarmToolkit.tools.forum_post.parametersSchema);
  expect(post({ body: "  Claiming the lexer.  ", replyTo: 3 })).toEqual({
    body: "Claiming the lexer.",
    replyTo: 3,
  });
  for (const input of [{ body: " " }, { body: "x".repeat(8193) }, { body: "x", replyTo: 0 }])
    expect(() => post(input)).toThrow();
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
  for (const tool of Object.values(SwarmToolkit.tools))
    expect(Tool.getJsonSchema(tool).type).toBe("object");
});

it.effect(
  "posts as the calling member, refuses threads outside a swarm and starts swarms within the caller's modes",
  () => {
    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const orchestrator = ThreadId.make("thread:orchestrator");
    const supervised = ThreadId.make("thread:supervised");
    const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (threadId) =>
        Effect.succeed(
          Testkit.liveThreadShell(
            threadId,
            threadId === supervised ? { runtimeMode: "approval-required" } : {},
          ),
        ),
      // The person's post below wakes the members.
      sendToThread: () =>
        Effect.succeed({
          run: { id: RunId.make("run-wake") },
          delivery: "queued",
        } as ThreadManagement.ThreadManagementSendResult),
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

        expect(yield* call(scopeFor(orchestrator), "forum_read", {})).toMatchObject({
          code: "invalid_request",
          message: "This thread is not in a swarm.",
        });
        expect(yield* call(scopeFor(orchestrator), "forum_post", { body: "Hi" })).toMatchObject({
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
        expect(yield* call(scopeFor(launched[1]!.threadId!), "forum_read", {})).toEqual({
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
        expect(yield* call(outside, "forum_read", {})).toMatchObject({
          code: "thread_credential_required",
        });
        expect((yield* swarms.list({ projectId })).swarms).toHaveLength(2);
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
        ),
      ),
    );
  },
);
