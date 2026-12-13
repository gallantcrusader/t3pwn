import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as AssessmentGraph from "../../../assessments/AssessmentGraphService.ts";
import * as Assessments from "../../../assessments/AssessmentService.ts";
import { runMigrations } from "../../../persistence/Migrations.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as Testkit from "../../McpToolAccess.testkit.ts";
import * as Handlers from "./handlers.ts";
import { AssessmentsToolkit } from "./tools.ts";

it("decodes the graph tools' inputs and rejects malformed ones", () => {
  const tools = AssessmentsToolkit.tools;
  const control = Schema.decodeUnknownSync(tools.assessment_intent_control.parametersSchema);
  expect(
    control({ assessmentId: "a", intentId: "i", action: "complete", summary: "done" }),
  ).toEqual({ assessmentId: "a", intentId: "i", action: "complete", summary: "done" });
  expect(() => control({ assessmentId: "a", intentId: "i", action: "reopen" })).toThrow();
  const hints = Schema.decodeUnknownSync(tools.assessment_hint_add.parametersSchema);
  expect(() => hints({ assessmentId: "a", hints: [] })).toThrow();
  const todos = Schema.decodeUnknownSync(tools.assessment_todos_update.parametersSchema);
  expect(() => todos({ assessmentId: "a", todos: [{ text: "x", status: "blocked" }] })).toThrow();
  const activity = Schema.decodeUnknownSync(tools.assessment_activity_list.parametersSchema);
  expect(() => activity({ assessmentId: "a", limit: 101 })).toThrow();
});

it.effect("drives hints, intent states, todos and activity for this project's assessment", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:assessment-mcp");
    const projectId = Testkit.liveThreadShell(threadId).projectId;
    for (const project of [projectId, ProjectId.make("project:other")]) {
      yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES (${project}, 'Assess', '/acme', '[]', '2026-01-01', '2026-01-01')`;
    }
    const scope: McpInvocationContext.McpInvocationScope = {
      environmentId: EnvironmentId.make("assessments-test"),
      requestNamespace: "assessments-test",
      issuedAt: 0,
      capabilities: new Set(["orchestration"]),
      client: undefined,
      thread: {
        threadId,
        providerSessionId: "session",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
    };
    const dependencies = Layer.mergeAll(
      Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
      Testkit.liveThreadsLayer,
    );
    const toolkit = yield* AssessmentsToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(Handlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const call = <Name extends keyof typeof AssessmentsToolkit.tools>(
      name: Name,
      input: Parameters<typeof toolkit.handle<Name>>[1],
    ) =>
      toolkit.handle(name, input).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.provide(dependencies),
        Effect.map((parts) => parts.at(-1)?.result),
      );

    const assessments = yield* Assessments.AssessmentService;
    const own = yield* assessments.create({ projectId, title: "Own", goal: "Prove it" });
    const other = yield* assessments.create({
      projectId: ProjectId.make("project:other"),
      title: "Other",
      goal: "Elsewhere",
    });
    const [intent] = yield* assessments.addIntents({
      assessmentId: own.id,
      summaries: ["Check login"],
    });

    expect(
      yield* call("assessment_hint_add", { assessmentId: own.id, hints: [{ text: "JWT in use" }] }),
    ).toMatchObject([{ kind: "hint", summary: "JWT in use" }]);
    expect(
      yield* call("assessment_intent_control", {
        assessmentId: own.id,
        intentId: intent!.id,
        action: "claim",
        threadId,
      }),
    ).toMatchObject({ intent: { id: intent!.id, state: "running" } });
    expect(
      yield* call("assessment_intent_control", {
        assessmentId: own.id,
        intentId: intent!.id,
        action: "complete",
        summary: "Login is fine",
      }),
    ).toMatchObject({ intent: { state: "done" } });
    expect(
      yield* call("assessment_intent_control", {
        assessmentId: own.id,
        intentId: intent!.id,
        action: "block",
      }),
    ).toMatchObject({ _tag: "AssessmentError", reason: "conflict" });
    expect(
      yield* call("assessment_todos_update", {
        assessmentId: own.id,
        todos: [{ text: "Map the API", status: "pending" }],
      }),
    ).toEqual([{ position: 0, text: "Map the API", status: "pending" }]);
    const activity = yield* call("assessment_activity_list", { assessmentId: own.id, limit: 10 });
    expect(activity).toMatchObject({
      entries: [{ type: "intent" }, { type: "intent" }, { type: "hint" }],
      nextCursor: null,
    });

    expect(
      yield* call("assessment_hint_add", { assessmentId: other.id, hints: [{ text: "nope" }] }),
    ).toMatchObject({ code: "invalid_request" });
    expect(yield* call("assessment_activity_list", { assessmentId: other.id })).toMatchObject({
      code: "invalid_request",
    });
  }).pipe(
    Effect.provide(
      Layer.merge(Assessments.layer, AssessmentGraph.layer).pipe(
        Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
        Layer.provide(NodeCrypto.layer),
      ),
    ),
  ),
);
