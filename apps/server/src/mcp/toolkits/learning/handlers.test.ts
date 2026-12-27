// oxlint-disable t3code/no-mock-soup-in-tests -- These suites double provider/thread/network services while running the tested service on real SQLite; Story.make would require unrelated runtime layers.
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as LearningService from "../../../learning/LearningService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as Handlers from "./handlers.ts";
import { LearningToolkit } from "./tools.ts";

it.effect(
  "binds search and record to the caller and denies recording after the provider loses the run",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const threadId = ThreadId.make("learning-caller");
        const shell = liveThreadShell(threadId);
        const inputs: unknown[] = [];
        let active = true;
        const scope: McpInvocationContext.McpInvocationScope = {
          environmentId: EnvironmentId.make("learning-environment"),
          requestNamespace: "learning-session",
          thread: {
            threadId,
            providerSessionId: "learning-session",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 0,
        };
        const dependencies = Layer.mergeAll(
          Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: () =>
              Effect.sync(() => ({ ...shell, activeRunId: active ? shell.activeRunId : null })),
          }),
          Layer.mock(LearningService.LearningService)({
            search: (input) =>
              Effect.sync(() => {
                inputs.push(input);
                return { lessons: [], nextCursor: null };
              }),
            record: (input) =>
              Effect.sync(() => {
                inputs.push(input);
                return { ...input, id: "lesson", createdAt: "2026-01-01T00:00:00.000Z" };
              }),
          }),
        );
        const toolkit = yield* LearningToolkit.pipe(
          Effect.provide(
            McpToolAccess.HandlersLayer.layer(Handlers.layer).pipe(Layer.provide(dependencies)),
          ),
        );
        yield* toolkit
          .handle("t3_learning_search", { query: "auth" })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
        const record = {
          text: "Validate the audience",
          sources: [{ file: "src/auth.ts", startLine: 1, endLine: 5 }],
        };
        yield* toolkit
          .handle("t3_learning_record", record)
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
        assert.deepStrictEqual(inputs, [
          { projectId: shell.projectId, query: "auth" },
          { ...record, projectId: shell.projectId, threadId },
        ]);
        active = false;
        const denied = yield* toolkit
          .handle("t3_learning_record", record)
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
        assert.strictEqual(inputs.length, 2);
        assert.deepInclude(denied.at(-1)?.result, {
          _tag: "OrchestratorMcpFailure",
          code: "parent_not_active",
        });
      }),
    ),
);
