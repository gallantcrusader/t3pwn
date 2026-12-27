// oxlint-disable t3code/no-mock-soup-in-tests -- projection stores and text generation are doubled to feed fixed turns without a model call.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as LearningService from "./LearningService.ts";
import * as LessonSuggestionService from "./LessonSuggestionService.ts";

const projectId = ProjectId.make("project-suggestions");
const threadId = ThreadId.make("thread-suggestions");

type Generate = TextGeneration.TextGeneration["Service"]["generateLessonSuggestions"];
type Turn = Pick<OrchestrationV2ThreadProjection, "messages" | "turnItems">;

const settled = (run: string, status: OrchestrationV2Run["status"] = "completed") =>
  ({
    type: "run.updated",
    threadId,
    payload: { id: RunId.make(run), status },
  }) as unknown as OrchestrationV2DomainEvent;

const turn = (items: ReadonlyArray<object>, answer = "The session check lives in auth.") =>
  ({
    messages: [
      { role: "user", text: "How do sessions expire?", streaming: false },
      { role: "assistant", text: answer, streaming: false },
    ],
    turnItems: items,
  }) as unknown as Turn;

/** A project checkout on disk, a thread in it, and the service reading turns from `turns`. */
const withProject = <A, E>(
  options: {
    readonly generate: Generate;
    readonly turns: (root: string) => Readonly<Record<string, Turn>>;
    readonly lineage?: object;
  },
  body: (context: {
    readonly root: string;
    readonly inputs: ReadonlyArray<Parameters<Generate>[0]>;
  }) => Effect.Effect<
    A,
    E,
    LearningService.LearningService | LessonSuggestionService.LessonSuggestionService
  >,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-lesson-suggestions-" });
    const outside = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-lesson-outside-" });
    yield* fileSystem.makeDirectory(path.join(root, "src"));
    yield* fileSystem.writeFileString(path.join(root, "src/auth.ts"), "a\nb\nc\nd\ne\n");
    yield* fileSystem.writeFileString(path.join(root, "src/session.ts"), "one\ntwo\nthree");
    yield* fileSystem.writeFileString(path.join(root, "src/untouched.ts"), "x\ny\n");
    yield* fileSystem.writeFileString(path.join(outside, "secret.ts"), "secret\n");
    yield* fileSystem.symlink(path.join(outside, "secret.ts"), path.join(root, "src/link.ts"));
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${projectId}, 'Suggestions', ${root}, '[]', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`;
    const inputs: Array<Parameters<Generate>[0]> = [];
    const turns = options.turns(root);
    const thread = {
      id: threadId,
      projectId,
      worktreePath: null,
      deletedAt: null,
      lineage: options.lineage ?? {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: threadId,
      },
    } as unknown as OrchestrationV2ThreadProjection["thread"];
    const dependencies = Layer.mergeAll(
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        findThread: () => Effect.succeed(thread),
        getThreadRecords: (_threadId, _fields, filter) =>
          Effect.succeed({
            thread,
            ...(turns[filter?.turnItemRunId ?? ""] ?? turn([])),
          } as never),
      }),
      Layer.mock(ProjectStore.ProjectStoreV2)({
        get: () =>
          Effect.succeedSome({ projectId, workspaceRoot: root } as ProjectStore.ProjectRow),
      }),
      Layer.mock(TextGeneration.TextGeneration)({
        generateLessonSuggestions: (input) => {
          inputs.push(input);
          return options.generate(input);
        },
      }),
      ServerSettings.layerTest({}),
    );
    return yield* body({ root, inputs }).pipe(
      Effect.provide(LessonSuggestionService.layer.pipe(Layer.provide(dependencies))),
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      LearningService.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(Sqlite.layerMemory, NodeCrypto.layer, NodeServices.layer),
        ),
      ),
    ),
  );

const edited = { type: "file_change", fileName: "src/auth.ts", diffStr: "@@ -1,2 +2,3 @@\n+b" };

it.effect("produces nothing for a project that has not opted in", () =>
  withProject(
    { generate: () => Effect.die("must not generate"), turns: () => ({ "run-1": turn([edited]) }) },
    ({ inputs }) =>
      Effect.gen(function* () {
        const suggestions = yield* LessonSuggestionService.LessonSuggestionService;
        const learning = yield* LearningService.LearningService;
        yield* suggestions.handle(settled("run-1"));
        yield* suggestions.drain;
        assert.strictEqual(inputs.length, 0);
        assert.deepStrictEqual((yield* learning.listSuggestions({ projectId })).suggestions, []);
      }),
  ),
);

it.effect(
  "suggests at most three lessons per settled turn, each cited to lines the turn's checkout has",
  () => {
    const lesson = (text: string, file: string, startLine: number, endLine: number) => ({
      text,
      sources: [{ file, startLine, endLine }],
    });
    const audience = "Token audience is validated before any handler runs.";
    return withProject(
      {
        generate: (input) =>
          Effect.succeed({
            lessons: input.conversation.includes("again")
              ? [lesson(audience, "src/auth.ts", 1, 2)]
              : [
                  lesson(audience, "src/auth.ts", 2, 4),
                  lesson("Untouched files are not evidence.", "src/untouched.ts", 1, 2),
                  lesson("Links may leave the checkout.", "src/link.ts", 1, 1),
                  lesson("Parents are outside.", "../outside.ts", 1, 1),
                  lesson("Lines start at one.", "src/auth.ts", 0, 2),
                  lesson("Lines end with the file.", "src/auth.ts", 6, 7),
                  lesson("A log is not a lesson. ".repeat(60), "src/auth.ts", 1, 1),
                  lesson("Idle sessions are dropped by the sweeper.", "./src/session.ts", 2, 99),
                  lesson("Refresh rotates the signing key.", "src/auth.ts", 5, 5),
                  lesson("A fourth valid lesson is one too many.", "src/auth.ts", 1, 1),
                ],
          }),
        // Tools report absolute paths as readily as relative ones.
        turns: (root) => ({
          "run-1": turn(
            [
              edited,
              { type: "file_search", results: [{ fileName: `${root}/src/session.ts`, line: 2 }] },
              { type: "dynamic_tool", input: { file_path: "src/link.ts" } },
              { type: "dynamic_tool", input: { file_path: "src/missing.ts" } },
              { type: "dynamic_tool", input: { path: "../outside.ts" } },
            ],
            "x".repeat(50_000),
          ),
          "run-2": turn([edited], "Checked again."),
        }),
      },
      ({ root, inputs }) =>
        Effect.gen(function* () {
          const suggestions = yield* LessonSuggestionService.LessonSuggestionService;
          const learning = yield* LearningService.LearningService;
          yield* learning.setSettings({ projectId, suggestLessons: true });
          yield* suggestions.handle(settled("run-1"));
          yield* suggestions.handle(settled("run-1", "running"));
          yield* suggestions.handle(settled("run-1"));
          yield* suggestions.drain;

          assert.strictEqual(inputs.length, 1);
          const [input] = inputs;
          assert.strictEqual(input?.cwd, root);
          assert.strictEqual(
            input?.touchedFiles,
            "- src/auth.ts (5 lines)\n  2: b\n- src/session.ts (3 lines)\n  2: two",
          );
          assert.isAtMost(input?.conversation.length ?? Infinity, 8_000);
          const stored = (yield* learning.listSuggestions({ projectId })).suggestions;
          assert.deepStrictEqual(
            new Map(stored.map((suggestion) => [suggestion.text, suggestion.sources])),
            new Map([
              [audience, [{ file: "src/auth.ts", startLine: 2, endLine: 4 }]],
              [
                "Idle sessions are dropped by the sweeper.",
                [{ file: "src/session.ts", startLine: 2, endLine: 3 }],
              ],
              [
                "Refresh rotates the signing key.",
                [{ file: "src/auth.ts", startLine: 5, endLine: 5 }],
              ],
            ]),
          );
          assert.isTrue(
            stored.every(
              (suggestion) => suggestion.threadId === threadId && suggestion.status === "pending",
            ),
          );

          // The next turn is told what the project already holds, and a repeat is not stored.
          yield* suggestions.handle(settled("run-2"));
          yield* suggestions.drain;
          assert.strictEqual(inputs.length, 2);
          assert.include(inputs[1]?.knownLessons, audience);
          assert.strictEqual((yield* learning.listSuggestions({ projectId })).pendingCount, 3);
        }),
    );
  },
);

it.effect("skips turns that used no tools and threads that are not listed", () =>
  Effect.gen(function* () {
    for (const options of [
      { turns: () => ({ "run-1": turn([{ type: "assistant_message" }]) }) },
      {
        turns: () => ({ "run-1": turn([edited]) }),
        lineage: {
          parentThreadId: threadId,
          relationshipToParent: "subagent",
          rootThreadId: threadId,
        },
      },
    ]) {
      yield* withProject(
        { ...options, generate: () => Effect.die("must not generate") },
        ({ inputs }) =>
          Effect.gen(function* () {
            const suggestions = yield* LessonSuggestionService.LessonSuggestionService;
            yield* (yield* LearningService.LearningService).setSettings({
              projectId,
              suggestLessons: true,
            });
            yield* suggestions.handle(settled("run-1"));
            yield* suggestions.drain;
            assert.strictEqual(inputs.length, 0);
          }),
      );
    }
  }),
);
