// oxlint-disable t3code/no-mock-soup-in-tests -- thread launch and management are doubled so planner launches are observed without starting provider sessions.
import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { AssessmentId } from "@t3tools/contracts/assessment";
import { MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import { AssessmentGraphService, layer as graphLayer } from "./AssessmentGraphService.ts";
import { AssessmentPlanningService, layer as planningLayer } from "./AssessmentPlanningService.ts";
import { PLANNER_ROUND_COMPLETE } from "./AssessmentPromptService.ts";
import { AssessmentService, layer as assessmentLayer } from "./AssessmentService.ts";

const projectId = ProjectId.make("project-planning");
const modelSelection: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-haiku-5-5",
};
const at = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

const makeRun = (threadId: ThreadId, ordinal: number, status: OrchestrationV2Run["status"]) =>
  ({
    id: RunId.make(`run:${threadId}:${ordinal}`),
    threadId,
    ordinal,
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`message:${threadId}:${ordinal}`),
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt: at,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  }) satisfies OrchestrationV2Run;

interface Recorded {
  readonly launches: ThreadLaunch.ThreadLaunchInput[];
  readonly sends: ThreadManagement.ThreadManagementSendInput[];
  readonly waits: ThreadManagement.ThreadManagementWaitInput[];
}

const harness = (options: { failLaunch?: boolean; timeOut?: boolean } = {}) => {
  const recorded: Recorded = { launches: [], sends: [], waits: [] };
  const launch = Layer.mock(ThreadLaunch.ThreadLaunchService)({
    launch: (input) => {
      recorded.launches.push(input);
      const threadId = input.threadId!;
      if (options.failLaunch === true) {
        return Effect.fail(
          new ThreadLaunch.ThreadLaunchError({
            operation: "create-thread",
            commandId: input.commandId,
            projectId: input.projectId,
            threadId,
            cause: new Error("provider offline"),
          }),
        );
      }
      return Effect.succeed({
        threadId,
        projection: {
          runs: [makeRun(threadId, 1, "running")],
        } as unknown as OrchestrationV2ThreadProjection,
        resumed: false,
      });
    },
  });
  const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
    sendToThread: (input) => {
      recorded.sends.push(input);
      return Effect.succeed({
        run: makeRun(input.threadId, recorded.sends.length + 1, "queued"),
        delivery: "started",
      } as ThreadManagement.ThreadManagementSendResult);
    },
    waitForThread: (input) => {
      recorded.waits.push(input);
      return Effect.succeed({
        threadId: input.threadId,
        run:
          options.timeOut === true
            ? makeRun(input.threadId, 1, "running")
            : { ...makeRun(input.threadId, 1, "completed"), id: input.runId! },
        timedOut: options.timeOut === true,
      });
    },
  });
  const layer = planningLayer.pipe(
    Layer.provideMerge(Layer.merge(graphLayer, assessmentLayer)),
    Layer.provide(Layer.merge(launch, threads)),
    Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
    Layer.provideMerge(NodeCrypto.layer),
  );
  return { recorded, layer };
};

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Planning', '/tmp/planning', '{}', '2026-01-01', '2026-01-01')`;
  const assessments = yield* AssessmentService;
  const assessment = yield* assessments.create({
    projectId,
    title: "Acme portal",
    goal: "Find auth bypasses on the Acme portal.",
  });
  return assessment.id;
});

const activityTypes = (assessmentId: AssessmentId) =>
  Effect.gen(function* () {
    const graph = yield* AssessmentGraphService;
    const page = yield* graph.activity({ assessmentId });
    return page.entries.map((entry) => entry.type).toReversed();
  });

describe("AssessmentPlanningService.planNextRound", () => {
  const first = harness();
  it.effect("launches the planner thread on the first round and sends fresh rounds after", () =>
    Effect.gen(function* () {
      const id = yield* seed;
      const planning = yield* AssessmentPlanningService;
      const assessments = yield* AssessmentService;

      const round1 = yield* planning.planNextRound({ assessmentId: id, modelSelection });
      expect(round1).toMatchObject({ assessmentId: id, round: 1, completed: true });
      expect(first.recorded.launches).toHaveLength(1);
      const launched = first.recorded.launches[0]!;
      expect(launched).toMatchObject({
        threadId: round1.threadId,
        projectId,
        title: "Assessment planner · Acme portal",
        tags: [`assessment:${id}`, `assessment-planner:${id}`],
        runtimeMode: "full-access",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        createdBy: "user",
        creationSource: "web",
      });
      expect(launched.initialMessage?.text).toContain("This is the first round");
      expect(launched.initialMessage?.text).toContain(PLANNER_ROUND_COMPLETE);
      expect(round1.runId).toBe(`run:${round1.threadId}:1`);
      expect(first.recorded.waits[0]).toMatchObject({
        threadId: round1.threadId,
        runId: round1.runId,
        timeoutMs: 600_000,
      });
      const afterFirst = yield* assessments.get(id);
      expect(afterFirst).toMatchObject({ plannerRound: 1, status: "running" });

      const round2 = yield* planning.planNextRound({
        assessmentId: id,
        modelSelection,
        runtimeMode: "approval-required",
      });
      expect(round2).toMatchObject({ round: 2, threadId: round1.threadId, completed: true });
      expect(first.recorded.launches).toHaveLength(1);
      expect(first.recorded.sends).toHaveLength(1);
      expect(first.recorded.sends[0]).toMatchObject({
        threadId: round1.threadId,
        projectId,
        freshContext: true,
        modelSelection,
      });
      expect(first.recorded.sends[0]!.text).toContain("round 2");
      expect(first.recorded.sends[0]!.text).toContain("follow-up round");
      expect((yield* assessments.get(id)).plannerRound).toBe(2);
      expect(yield* activityTypes(id)).toEqual([
        "round_started",
        "round_finished",
        "round_started",
        "round_finished",
      ]);
    }).pipe(Effect.provide(first.layer)),
  );

  const timedOut = harness({ timeOut: true });
  it.effect("records a timed-out round without failing", () =>
    Effect.gen(function* () {
      const id = yield* seed;
      const result = yield* (yield* AssessmentPlanningService).planNextRound({
        assessmentId: id,
        modelSelection,
      });
      expect(result).toMatchObject({ round: 1, completed: false });
      const graph = yield* AssessmentGraphService;
      const latest = (yield* graph.activity({ assessmentId: id, limit: 1 })).entries[0];
      expect(latest).toMatchObject({
        type: "round_finished",
        detail: { round: 1, completed: false, timedOut: true },
      });
    }).pipe(Effect.provide(timedOut.layer)),
  );

  const rejected = harness();
  it.effect("refuses paused and finished assessments without starting a thread", () =>
    Effect.gen(function* () {
      const id = yield* seed;
      const planning = yield* AssessmentPlanningService;
      const assessments = yield* AssessmentService;
      yield* assessments.control({ id, action: "pause" });
      const paused = yield* Effect.flip(
        planning.planNextRound({ assessmentId: id, modelSelection }),
      );
      expect(paused.reason).toBe("conflict");
      yield* assessments.control({ id, action: "stop" });
      const stopped = yield* Effect.flip(
        planning.planNextRound({ assessmentId: id, modelSelection }),
      );
      expect(stopped.reason).toBe("invalid");
      expect(rejected.recorded.launches).toHaveLength(0);
      expect((yield* assessments.get(id)).plannerRound).toBe(0);
    }).pipe(Effect.provide(rejected.layer)),
  );

  const failing = harness({ failLaunch: true });
  it.effect("records a failed launch and gives the round back", () =>
    Effect.gen(function* () {
      const id = yield* seed;
      const error = yield* Effect.flip(
        (yield* AssessmentPlanningService).planNextRound({ assessmentId: id, modelSelection }),
      );
      expect(error.reason).toBe("launch-failed");
      const assessment = yield* (yield* AssessmentService).get(id);
      expect(assessment).toMatchObject({ plannerRound: 0, status: "created" });
      expect(yield* activityTypes(id)).toEqual(["round_failed"]);
    }).pipe(Effect.provide(failing.layer)),
  );
});

describe("AssessmentPlanningService.dispatchIntent", () => {
  const dispatch = harness();
  it.effect("claims an open intent and launches a tagged worker with its prompt", () =>
    Effect.gen(function* () {
      const id = yield* seed;
      const assessments = yield* AssessmentService;
      const planning = yield* AssessmentPlanningService;
      const [intent] = yield* assessments.addIntents({
        assessmentId: id,
        summaries: ["Test /api/users for IDOR"],
        priority: 8,
      });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO assessment_prompt_versions
          (assessment_id, kind, version, override_text, created_at)
        VALUES (${id}, 'worker', 1, 'Use curl only.', '2026-01-01T00:00:00.000Z')`;
      const result = yield* planning.dispatchIntent({
        assessmentId: id,
        intentId: intent!.id,
        modelSelection,
      });
      expect(result.intent).toMatchObject({ id: intent!.id, state: "running" });
      expect(result.runId).toBe(`run:${result.threadId}:1`);
      const launched = dispatch.recorded.launches[0]!;
      expect(launched).toMatchObject({
        threadId: result.threadId,
        tags: [`assessment:${id}`, `assessment-worker:${id}`],
        workspaceStrategy: { type: "root" },
        modelSelection,
      });
      expect(launched.initialMessage?.text).toContain(`intentId "${intent!.id}"`);
      expect(launched.initialMessage?.text).toContain("Test /api/users for IDOR");
      expect(launched.initialMessage?.text).toContain("Use curl only.");

      const rows = yield* sql<{ state: string; thread_id: string; run_id: string }>`
        SELECT state, thread_id, run_id FROM assessment_nodes WHERE id = ${intent!.id}`;
      expect(rows[0]).toEqual({
        state: "running",
        thread_id: result.threadId,
        run_id: result.runId,
      });
      expect(yield* activityTypes(id)).toEqual(["intent", "intent_dispatched"]);

      const again = yield* Effect.flip(
        planning.dispatchIntent({ assessmentId: id, intentId: intent!.id, modelSelection }),
      );
      expect(again.reason).toBe("conflict");
      expect(dispatch.recorded.launches).toHaveLength(1);
    }).pipe(Effect.provide(dispatch.layer)),
  );

  const failing = harness({ failLaunch: true });
  it.effect("leaves the intent open when the worker cannot launch", () =>
    Effect.gen(function* () {
      const id = yield* seed;
      const [intent] = yield* (yield* AssessmentService).addIntents({
        assessmentId: id,
        summaries: ["Probe the admin panel"],
      });
      const error = yield* Effect.flip(
        (yield* AssessmentPlanningService).dispatchIntent({
          assessmentId: id,
          intentId: intent!.id,
          modelSelection,
        }),
      );
      expect(error.reason).toBe("launch-failed");
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{ state: string; thread_id: string | null }>`
        SELECT state, thread_id FROM assessment_nodes WHERE id = ${intent!.id}`;
      expect(rows[0]).toEqual({ state: "open", thread_id: null });
      expect(yield* activityTypes(id)).toEqual(["intent", "intent_dispatch_failed"]);
    }).pipe(Effect.provide(failing.layer)),
  );
});
