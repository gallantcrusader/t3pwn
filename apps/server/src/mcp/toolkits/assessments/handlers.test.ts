// oxlint-disable t3code/no-mock-soup-in-tests -- the engine, scope and thread shells are doubled to record tool calls; assessment services and SQLite are real.
import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { type AssessmentId } from "@t3tools/contracts/assessment";
import { AssessmentTemplateId } from "@t3tools/contracts/assessmentOperations";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  assessmentControlTag,
  assessmentPlannerTag,
  assessmentWorkerTag,
} from "@t3tools/shared/assessmentTags";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as AssessmentEngine from "../../../assessments/AssessmentEngine.ts";
import * as AssessmentGraph from "../../../assessments/AssessmentGraphService.ts";
import * as AssessmentOperations from "../../../assessments/AssessmentOperationsService.ts";
import * as Assessments from "../../../assessments/AssessmentService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { runMigrations } from "../../../persistence/Migrations.ts";
import * as ScopeService from "../../../security/ScopeService.ts";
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

const servicesLayer = AssessmentOperations.layer.pipe(
  Layer.provideMerge(Layer.merge(Assessments.layer, AssessmentGraph.layer)),
  Layer.provide(
    Layer.mock(ScopeService.ScopeService)({
      get: () => Effect.succeed({ allowedTargets: ["example.com"] }),
      check: () => Effect.succeed({ allowed: false, configured: true, reason: "test" }),
    }),
  ),
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  Layer.provide(NodeCrypto.layer),
);

/** Runs tools as `threadId`, whose shell carries `tagsByThread`'s tags. */
const harness = Effect.fn(function* (tagsByThread: ReadonlyMap<ThreadId, ReadonlyArray<string>>) {
  yield* runMigrations();
  const sql = yield* SqlClient.SqlClient;
  const graph = yield* AssessmentGraph.AssessmentGraphService;
  const projectId = Testkit.liveThreadShell(ThreadId.make("thread:any")).projectId;
  for (const project of [projectId, ProjectId.make("project:other")]) {
    yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${project}, 'Assess', '/acme', '[]', '2026-01-01', '2026-01-01')`;
  }
  const assessments = yield* Assessments.AssessmentService;
  const engineCalls: Array<{ readonly op: string; readonly intentId?: string }> = [];
  const engine = Layer.mock(AssessmentEngine.AssessmentEngine)({
    markGoalMet: graph.markGoalMet,
    control: (input) =>
      Effect.sync(() => void engineCalls.push({ op: input.action })).pipe(
        Effect.andThen(assessments.control(input)),
      ),
    killWork: (input) => Effect.sync(() => void engineCalls.push({ op: "kill", ...input })),
    steerWork: (input) => Effect.sync(() => void engineCalls.push({ op: "steer", ...input })),
  });
  const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: (threadId) =>
      Effect.succeed({
        ...Testkit.liveThreadShell(threadId),
        tags: [...(tagsByThread.get(threadId) ?? [])],
      }),
  });
  const dependencies = (threadId: ThreadId) =>
    Layer.mergeAll(
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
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
      } satisfies McpInvocationContext.McpInvocationScope),
      threads,
      engine,
    );
  const human = ThreadId.make("thread:assessment-mcp");
  const toolkit = yield* AssessmentsToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(Handlers.layer).pipe(Layer.provide(dependencies(human))),
    ),
  );
  const call = <Name extends keyof typeof AssessmentsToolkit.tools>(
    name: Name,
    input: Parameters<typeof toolkit.handle<Name>>[1],
    threadId: ThreadId = human,
  ) =>
    toolkit.handle(name, input).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.provide(dependencies(threadId)),
      Effect.map((parts) => parts.at(-1)?.result),
    );
  return { call, projectId, human, engineCalls };
});

it.effect("drives hints, intent states, todos and activity for this project's assessment", () =>
  Effect.gen(function* () {
    const { call, projectId, human: threadId } = yield* harness(new Map());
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
  }).pipe(Effect.provide(servicesLayer)),
);

it.effect("starts from a template inside the scope, and controls through the engine", () =>
  Effect.gen(function* () {
    const { call, engineCalls } = yield* harness(new Map());
    expect(yield* call("list_assessment_templates", {})).toMatchObject({
      templates: expect.arrayContaining([
        expect.objectContaining({ id: "builtin-api-service", revision: 1 }),
      ]),
    });
    const templateId = AssessmentTemplateId.make("builtin-api-service");
    const title = "Payments API";
    expect(yield* call("create_assessment", { title })).toMatchObject({ code: "invalid_request" });
    expect(
      yield* call("create_assessment", { title, templateId, targets: ["outside.test"] }),
    ).toMatchObject({ _tag: "AssessmentError", reason: "out-of-scope" });
    const created = yield* call("create_assessment", {
      title,
      templateId,
      targets: ["example.com"],
    });
    expect(created).toMatchObject({ category: "api", title });
    const id = (created as { readonly id: AssessmentId }).id;
    yield* call("control_assessment", { id, action: "pause" });
    expect(yield* call("control_assessment", { id, action: "archive" })).toMatchObject({
      archivedAt: expect.any(String),
    });
    expect(yield* call("control_assessment", { id, action: "unarchive" })).toMatchObject({
      archivedAt: null,
    });
    expect(engineCalls).toEqual([{ op: "pause" }]);
  }).pipe(Effect.provide(servicesLayer)),
);

it.effect("holds engine threads to their assessment role and wires the engine tools", () =>
  Effect.gen(function* () {
    const tags = new Map<ThreadId, ReadonlyArray<string>>();
    const { call, projectId, engineCalls } = yield* harness(tags);
    const assessments = yield* Assessments.AssessmentService;
    const own = yield* assessments.create({ projectId, title: "Own", goal: "Prove it" });
    const elsewhere = yield* assessments.create({ projectId, title: "Elsewhere", goal: "Other" });
    const planner = ThreadId.make("thread:planner");
    const worker = ThreadId.make("thread:worker");
    const control = ThreadId.make("thread:control");
    const stranger = ThreadId.make("thread:stranger");
    tags.set(planner, [assessmentPlannerTag(own.id)]);
    tags.set(worker, [assessmentWorkerTag(own.id)]);
    tags.set(control, [assessmentControlTag(own.id)]);
    tags.set(stranger, [assessmentWorkerTag(elsewhere.id)]);
    const [goal] = yield* assessments.addGoals({ assessmentId: own.id, goals: [{ text: "RCE" }] });
    const [intent] = yield* assessments.addIntents({
      assessmentId: own.id,
      summaries: ["Probe upload"],
    });
    const roleDenied = { _tag: "OrchestratorMcpFailure", code: "invalid_request" };

    // Workers record evidence and finish their intent; they cannot plan.
    expect(
      yield* call("assessment_intent_add", { assessmentId: own.id, summaries: ["x"] }, worker),
    ).toMatchObject({ ...roleDenied, message: expect.stringContaining("planner/control") });
    expect(
      yield* call("assessment_goal_met", { assessmentId: own.id, goalId: goal!.id }, worker),
    ).toMatchObject(roleDenied);
    expect(
      yield* call(
        "assessment_fact_record",
        { assessmentId: own.id, intentId: intent!.id, summary: "Upload accepts .php" },
        worker,
      ),
    ).toMatchObject({ kind: "fact" });
    expect(
      yield* call(
        "assessment_intent_control",
        { assessmentId: own.id, intentId: intent!.id, action: "cancel" },
        worker,
      ),
    ).toMatchObject({ ...roleDenied, message: expect.stringContaining("complete or block") });
    expect(
      yield* call("assessment_worker_trace", { assessmentId: own.id, mode: "list" }, worker),
    ).toMatchObject({ entries: [] });

    // Planners plan and steer but do not record facts; the control thread alone adds constraints.
    expect(
      yield* call("assessment_fact_record", { assessmentId: own.id, summary: "guess" }, planner),
    ).toMatchObject({ ...roleDenied, message: expect.stringContaining("only the worker role") });
    expect(
      yield* call("assessment_intent_add", { assessmentId: own.id, summaries: ["y"] }, planner),
    ).toMatchObject([{ kind: "intent", summary: "y" }]);
    expect(
      yield* call(
        "assessment_constraint_add",
        { assessmentId: own.id, constraints: [{ type: "deny", text: "No DoS" }] },
        planner,
      ),
    ).toMatchObject(roleDenied);
    expect(
      yield* call(
        "assessment_steer_work",
        { assessmentId: own.id, intentId: intent!.id, message: "Try .phtml" },
        planner,
      ),
    ).toEqual({});
    expect(
      yield* call("assessment_kill_work", { assessmentId: own.id, intentId: intent!.id }, control),
    ).toEqual({});
    expect(engineCalls).toMatchObject([
      { op: "steer", intentId: intent!.id },
      { op: "kill", intentId: intent!.id },
    ]);
    expect(
      yield* call(
        "assessment_goal_met",
        { assessmentId: own.id, goalId: goal!.id, evidence: "fact: upload runs php" },
        planner,
      ),
    ).toMatchObject({ id: goal!.id, kind: "goal", state: "met" });

    // A thread tagged for another assessment is refused even for reads.
    expect(yield* call("assessment_overview", { id: own.id }, stranger)).toMatchObject({
      ...roleDenied,
      message: expect.stringContaining("different assessment"),
    });
    // Reads stay open to every role of this assessment.
    expect(yield* call("assessment_overview", { id: own.id }, worker)).toMatchObject({
      assessment: { id: own.id },
    });
  }).pipe(Effect.provide(servicesLayer)),
);

it.effect("adds operator constraints with activity, for the control thread and humans", () =>
  Effect.gen(function* () {
    const tags = new Map<ThreadId, ReadonlyArray<string>>();
    const { call, projectId } = yield* harness(tags);
    const assessments = yield* Assessments.AssessmentService;
    const graph = yield* AssessmentGraph.AssessmentGraphService;
    const own = yield* assessments.create({ projectId, title: "Own", goal: "Prove it" });
    const control = ThreadId.make("thread:control");
    tags.set(control, [assessmentControlTag(own.id)]);

    const added = yield* call(
      "assessment_constraint_add",
      {
        assessmentId: own.id,
        constraints: [
          { type: "deny", text: "No brute force" },
          { type: "allow", text: "Staging only" },
        ],
      },
      control,
    );
    expect(added).toMatchObject([
      { assessmentId: own.id, type: "deny", text: "No brute force" },
      { assessmentId: own.id, type: "allow", text: "Staging only" },
    ]);
    expect(
      yield* call("assessment_constraint_add", {
        assessmentId: own.id,
        constraints: [{ type: "deny", text: "No DoS" }],
      }),
    ).toMatchObject([{ type: "deny", text: "No DoS" }]);
    expect((yield* graph.listConstraints(own.id)).map((c) => c.text)).toEqual([
      "No brute force",
      "Staging only",
      "No DoS",
    ]);
    const activity = yield* graph.activity({ assessmentId: own.id });
    expect(activity.entries.filter((entry) => entry.type === "constraint")).toHaveLength(3);

    const add = Schema.decodeUnknownEffect(
      AssessmentsToolkit.tools.assessment_constraint_add.parametersSchema,
    );
    expect(yield* Effect.flip(add({ assessmentId: "a", constraints: [] }))).toBeDefined();
    expect(
      yield* Effect.flip(add({ assessmentId: "a", constraints: [{ type: "ask", text: "x" }] })),
    ).toBeDefined();
    expect(
      yield* Effect.flip(
        add({
          assessmentId: "a",
          constraints: Array.from({ length: 21 }, () => ({ type: "deny", text: "x" })),
        }),
      ),
    ).toBeDefined();
  }).pipe(Effect.provide(servicesLayer)),
);
