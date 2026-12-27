// oxlint-disable t3code/no-mock-soup-in-tests -- thread launch and management are doubled so worker launches are observed without starting provider sessions.
import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { type AssessmentError, AssessmentId } from "@t3tools/contracts/assessment";
import { MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import {
  AssessmentEngine,
  layer as engineLayer,
  PLANNER_IDLE_MS,
  retryBackoffMs,
} from "./AssessmentEngine.ts";
import { AssessmentGraphService, layer as graphLayer } from "./AssessmentGraphService.ts";
import { layer as planningLayer } from "./AssessmentPlanningService.ts";
import { AssessmentService, layer as assessmentLayer } from "./AssessmentService.ts";

const projectId = ProjectId.make("project-engine");
const modelSelection: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-haiku-5-5",
};
const at = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

type RunStatus = OrchestrationV2Run["status"];

const makeRun = (threadId: ThreadId, runId: string, status: RunStatus) =>
  ({
    id: RunId.make(runId),
    threadId,
    ordinal: 1,
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`message:${runId}`),
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt: at,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  }) satisfies OrchestrationV2Run;

/**
 * Fake threads: planner rounds run `onPlan` and complete at once; each worker run waits for
 * its gate, which the test resolves with `finish`.
 */
const harness = () => {
  const state = {
    onPlan: (_round: number): Effect.Effect<void, AssessmentError> => Effect.void,
    plannerRounds: 0,
    plannerThreads: new Set<string>(),
    workerLaunches: [] as ThreadLaunch.ThreadLaunchInput[],
    sends: [] as ThreadManagement.ThreadManagementSendInput[],
    interrupts: [] as string[],
    gates: new Map<string, Deferred.Deferred<RunStatus>>(),
    latestRun: new Map<string, string>(),
  };
  const gate = (runId: string) => {
    const existing = state.gates.get(runId);
    if (existing !== undefined) return existing;
    const created = Deferred.makeUnsafe<RunStatus>();
    state.gates.set(runId, created);
    return created;
  };
  const startRun = (threadId: string, runId: string) => {
    state.latestRun.set(threadId, runId);
    gate(runId);
  };
  const launch = Layer.mock(ThreadLaunch.ThreadLaunchService)({
    launch: (input) =>
      Effect.sync(() => {
        const threadId = input.threadId!;
        if (input.tags?.some((tag) => tag.startsWith("assessment-planner:")) === true) {
          state.plannerThreads.add(threadId);
        } else {
          state.workerLaunches.push(input);
        }
        const runId = `run:${threadId}:1`;
        startRun(threadId, runId);
        return {
          threadId,
          projection: {
            runs: [makeRun(threadId, runId, "running")],
          } as unknown as OrchestrationV2ThreadProjection,
          resumed: false,
        };
      }),
  });
  const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
    sendToThread: (input) =>
      Effect.sync(() => {
        state.sends.push(input);
        const runId = `run:${input.threadId}:send-${state.sends.length}`;
        if (input.mode !== "steer") startRun(input.threadId, runId);
        return {
          run: makeRun(input.threadId, runId, "queued"),
          delivery: input.mode === "steer" ? "steered" : "started",
        } as ThreadManagement.ThreadManagementSendResult;
      }),
    waitForThread: (input) =>
      Effect.gen(function* () {
        const runId = input.runId ?? state.latestRun.get(input.threadId)!;
        if (state.plannerThreads.has(input.threadId)) {
          state.plannerRounds++;
          yield* Effect.orDie(state.onPlan(state.plannerRounds));
          return {
            threadId: input.threadId,
            run: makeRun(input.threadId, runId, "completed"),
            timedOut: false,
          };
        }
        const status = yield* Deferred.await(gate(runId));
        return {
          threadId: input.threadId,
          run: makeRun(input.threadId, runId, status),
          timedOut: false,
        };
      }),
    interruptThread: (input) =>
      Effect.gen(function* () {
        state.interrupts.push(input.threadId);
        const runId = state.latestRun.get(input.threadId);
        if (runId !== undefined) yield* Deferred.succeed(gate(runId), "interrupted");
        return { type: "no_active_run" as const };
      }),
  });
  const layer = engineLayer.pipe(
    Layer.provideMerge(planningLayer),
    Layer.provideMerge(Layer.merge(graphLayer, assessmentLayer)),
    Layer.provideMerge(Layer.merge(launch, threads)),
    Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
    Layer.provideMerge(NodeCrypto.layer),
  );
  const finish = (runId: string, status: RunStatus) => Deferred.succeed(gate(runId), status);
  return { state, layer, finish };
};

/**
 * Runs `effect` from a test-clock wake. The clock's adjust then waits until every fiber that
 * work scheduled (engine loops, watchers) has suspended again, so assertions see a settled engine.
 */
const drain = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(Effect.andThen(Effect.sleep("1 millis"), effect));
    yield* TestClock.adjust("1 millis");
    return yield* Fiber.join(fiber);
  });

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Engine', '/tmp/engine', '{}', '2026-01-01', '2026-01-01')`;
  const assessment = yield* (yield* AssessmentService).create({
    projectId,
    title: "Acme portal",
    goal: "Find auth bypasses on the Acme portal.",
  });
  return assessment.id;
});

const addIntentsOnFirstRound = (
  h: ReturnType<typeof harness>,
  assessmentId: AssessmentId,
  summaries: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const assessments = yield* AssessmentService;
    h.state.onPlan = (round) =>
      round === 1
        ? assessments.addIntents({ assessmentId, summaries: [...summaries] }).pipe(Effect.asVoid)
        : Effect.void;
  });

interface RunRow {
  readonly id: string;
  readonly intent_id: string;
  readonly thread_id: string;
  readonly run_id: string;
  readonly status: string;
  readonly attempt: number;
  readonly worker_slot: number | null;
  readonly error: string | null;
}

const runs = (assessmentId: AssessmentId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<RunRow>`SELECT id, intent_id, thread_id, run_id, status, attempt, worker_slot,
        error
      FROM assessment_runs WHERE assessment_id = ${assessmentId} ORDER BY started_at, worker_slot`;
  });

const intentStates = (assessmentId: AssessmentId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly state: string }>`SELECT state FROM assessment_nodes
      WHERE assessment_id = ${assessmentId} AND kind = 'intent' ORDER BY state`;
    return rows.map((row) => row.state);
  });

const activityTypes = (assessmentId: AssessmentId) =>
  Effect.gen(function* () {
    const page = yield* (yield* AssessmentGraphService).activity({ assessmentId, limit: 100 });
    return page.entries.map((entry) => entry.type).toReversed();
  });

describe("AssessmentEngine", () => {
  const slots = harness();
  it.effect("fills worker slots, reuses freed slot threads, and plans only when idle", () =>
    Effect.gen(function* () {
      const id = yield* seed;
      const engine = yield* AssessmentEngine;
      yield* addIntentsOnFirstRound(slots, id, ["intent a", "intent b", "intent c", "intent d"]);

      yield* drain(engine.start({ assessmentId: id, modelSelection, workerSlots: 3 }));
      const assessment = yield* (yield* AssessmentService).get(id);
      expect(assessment).toMatchObject({
        status: "running",
        workerSlots: 3,
        plannerModelSelection: modelSelection,
        workerModelSelection: modelSelection,
        engineStatus: "waiting",
      });
      expect(slots.state.plannerRounds).toBe(1);
      expect(slots.state.workerLaunches).toHaveLength(3);
      expect(yield* engine.status(id)).toMatchObject({
        running: true,
        activeWorkers: 3,
        openIntents: 1,
        runningIntents: 3,
      });
      const firstRuns = yield* runs(id);
      expect(firstRuns.map((run) => [run.status, run.attempt, run.worker_slot])).toEqual([
        ["running", 1, 0],
        ["running", 1, 1],
        ["running", 1, 2],
      ]);

      const [slot0, ...rest] = firstRuns;
      yield* drain(slots.finish(slot0!.run_id, "completed"));
      expect(slots.state.sends).toHaveLength(1);
      expect(slots.state.sends[0]).toMatchObject({
        threadId: slot0!.thread_id,
        freshContext: true,
        mode: "auto",
      });
      expect(yield* intentStates(id)).toEqual(["done", "running", "running", "running"]);
      expect(slots.state.plannerRounds).toBe(1);

      const refill = (yield* runs(id)).find(
        (run) => run.status === "running" && run.worker_slot === 0,
      );
      yield* drain(
        Effect.forEach([...rest.map((run) => run.run_id), refill!.run_id], (runId) =>
          slots.finish(runId, "completed"),
        ),
      );
      expect(yield* intentStates(id)).toEqual(["done", "done", "done", "done"]);
      expect(slots.state.plannerRounds).toBe(2);

      // An empty round waits out the idle delay instead of replanning at once.
      yield* TestClock.adjust(PLANNER_IDLE_MS - 1_000);
      expect(slots.state.plannerRounds).toBe(2);
      yield* TestClock.adjust(1_000);
      expect(slots.state.plannerRounds).toBe(3);
      expect(yield* activityTypes(id)).toContain("planner_idle");
    }).pipe(Effect.provide(slots.layer)),
  );

  const retries = harness();
  it.effect("retries a failed worker run after a backoff and blocks after three attempts", () =>
    Effect.gen(function* () {
      const id = yield* seed;
      const engine = yield* AssessmentEngine;
      yield* addIntentsOnFirstRound(retries, id, ["flaky intent"]);
      const fallback = { ...modelSelection, model: "claude-sonnet-5-5" };
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE assessments SET worker_fallback_json = ${JSON.stringify([fallback])}
        WHERE id = ${id}`;
      yield* drain(engine.start({ assessmentId: id, modelSelection, workerSlots: 1 }));

      for (const attempt of [1, 2]) {
        const live = (yield* runs(id)).find((run) => run.status === "running")!;
        expect(live.attempt).toBe(attempt);
        yield* drain(retries.finish(live.run_id, "failed"));
        expect(yield* intentStates(id)).toEqual(["running"]);
        expect((yield* engine.status(id)).activeWorkers).toBe(0);
        yield* TestClock.adjust(retryBackoffMs(attempt));
      }
      const last = (yield* runs(id)).find((run) => run.status === "running")!;
      expect(last.attempt).toBe(3);
      yield* drain(retries.finish(last.run_id, "failed"));

      expect((yield* runs(id)).map((run) => [run.status, run.attempt])).toEqual([
        ["failed", 1],
        ["failed", 2],
        ["failed", 3],
      ]);
      expect(yield* intentStates(id)).toEqual(["blocked"]);
      expect(retries.state.workerLaunches).toHaveLength(1);
      const workerSends = retries.state.sends.filter(
        (send) => !retries.state.plannerThreads.has(send.threadId),
      );
      expect(workerSends.map((send) => send.threadId)).toEqual([
        retries.state.workerLaunches[0]!.threadId,
        retries.state.workerLaunches[0]!.threadId,
      ]);
      expect(retries.state.workerLaunches[0]!.modelSelection).toEqual(modelSelection);
      expect(workerSends.map((send) => send.modelSelection)).toEqual([fallback, fallback]);
      const types = yield* activityTypes(id);
      expect(types.filter((type) => type === "worker_retry")).toHaveLength(2);
      expect(retries.state.plannerRounds).toBe(2);
    }).pipe(Effect.provide(retries.layer)),
  );

  const control = harness();
  it.effect("pause halts work, resume redispatches, stop and delete end the engine", () =>
    Effect.gen(function* () {
      const id = yield* seed;
      const engine = yield* AssessmentEngine;
      yield* addIntentsOnFirstRound(control, id, ["intent a", "intent b"]);
      yield* drain(engine.start({ assessmentId: id, modelSelection, workerSlots: 2 }));
      const workerThreads = control.state.workerLaunches.map((launch) => launch.threadId);
      const plannerThread = [...control.state.plannerThreads][0]!;

      const paused = yield* drain(engine.control({ id, action: "pause" }));
      expect(paused).toMatchObject({ status: "paused", paused: true, engineStatus: "idle" });
      expect(new Set(control.state.interrupts)).toEqual(new Set([...workerThreads, plannerThread]));
      expect(yield* intentStates(id)).toEqual(["open", "open"]);
      expect((yield* runs(id)).map((run) => run.status)).toEqual(["interrupted", "interrupted"]);
      expect(yield* engine.status(id)).toMatchObject({ running: false, activeWorkers: 0 });

      yield* TestClock.adjust(PLANNER_IDLE_MS);
      expect(control.state.plannerRounds).toBe(1);
      expect(control.state.sends).toHaveLength(0);

      yield* drain(engine.control({ id, action: "resume" }));
      expect(control.state.sends.map((send) => send.threadId).toSorted()).toEqual(
        [...workerThreads].toSorted(),
      );
      expect(yield* intentStates(id)).toEqual(["running", "running"]);
      expect((yield* engine.status(id)).running).toBe(true);

      const stopped = yield* drain(engine.control({ id, action: "stop" }));
      expect(stopped.status).toBe("stopped");
      expect((yield* engine.status(id)).running).toBe(false);

      yield* drain(engine.delete({ id }));
      const missing = yield* Effect.flip(engine.status(id));
      expect(missing.reason).toBe("not-found");
      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql<{ readonly status: string }>`SELECT status FROM assessments
        WHERE id = ${id}`;
      expect(row?.status).toBe("deleted");
    }).pipe(Effect.provide(control.layer)),
  );

  const deadline = harness();
  it.effect("settles as timed out when the deadline passes", () =>
    Effect.gen(function* () {
      const id = yield* seed;
      const engine = yield* AssessmentEngine;
      yield* addIntentsOnFirstRound(deadline, id, ["long intent"]);
      const deadlineAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 45 }));
      yield* drain(engine.start({ assessmentId: id, modelSelection, workerSlots: 1, deadlineAt }));
      expect(yield* intentStates(id)).toEqual(["running"]);

      yield* TestClock.adjust(45_000);
      const assessment = yield* (yield* AssessmentService).get(id);
      expect(assessment).toMatchObject({ status: "timeout", engineStatus: "idle" });
      expect(deadline.state.interrupts).toContain(deadline.state.workerLaunches[0]!.threadId);
      expect(yield* intentStates(id)).toEqual(["open"]);
      expect(yield* activityTypes(id)).toContain("deadline");
      expect((yield* engine.status(id)).running).toBe(false);
    }).pipe(Effect.provide(deadline.layer)),
  );

  const recovery = harness();
  it.effect("recovers running assessments by resetting stale work and restarting the engine", () =>
    Effect.gen(function* () {
      const id = yield* seed;
      const engine = yield* AssessmentEngine;
      const assessments = yield* AssessmentService;
      const graph = yield* AssessmentGraphService;
      const sql = yield* SqlClient.SqlClient;
      const modelJson = JSON.stringify(modelSelection);
      yield* sql`UPDATE assessments SET status = 'running', planner_model_json = ${modelJson},
        worker_model_json = ${modelJson}, worker_slots = 1 WHERE id = ${id}`;
      const [intent] = yield* assessments.addIntents({ assessmentId: id, summaries: ["stale"] });
      yield* graph.controlIntent({
        assessmentId: id,
        intentId: intent!.id,
        action: "claim",
        threadId: "stale-thread",
      });
      yield* sql`INSERT INTO assessment_runs (id, assessment_id, intent_id, thread_id, run_id,
          status, started_at, attempt)
        VALUES ('stale-run', ${id}, ${intent!.id}, 'stale-thread', 'stale', 'running',
          '2026-01-01T00:00:00.000Z', 1)`;
      const paused = yield* assessments.create({ projectId, title: "Paused", goal: "" });
      yield* assessments.control({ id: paused.id, action: "pause" });

      yield* drain(engine.recover());
      const all = yield* runs(id);
      expect(all.find((run) => run.id === "stale-run")).toMatchObject({
        status: "failed",
        error: "server restarted",
      });
      expect(all.find((run) => run.id !== "stale-run")).toMatchObject({
        status: "running",
        attempt: 2,
        intent_id: intent!.id,
      });
      expect(recovery.state.workerLaunches).toHaveLength(1);
      expect(yield* activityTypes(id)).toContain("engine_recovered");
      expect((yield* engine.status(id)).running).toBe(true);
      expect((yield* engine.status(paused.id)).running).toBe(false);
    }).pipe(Effect.provide(recovery.layer)),
  );

  const goals = harness();
  it.effect("settles as done once every goal is met", () =>
    Effect.gen(function* () {
      const id = yield* seed;
      const engine = yield* AssessmentEngine;
      yield* addIntentsOnFirstRound(goals, id, ["intent a"]);
      yield* drain(engine.start({ assessmentId: id, modelSelection, workerSlots: 1 }));
      const sql = yield* SqlClient.SqlClient;
      const [goal] = yield* sql<{ readonly id: string }>`SELECT id FROM assessment_nodes
        WHERE assessment_id = ${id} AND kind = 'goal'`;

      yield* drain(engine.markGoalMet({ assessmentId: id, goalId: goal!.id, evidence: "admin" }));
      const assessment = yield* (yield* AssessmentService).get(id);
      expect(assessment.status).toBe("done");
      expect(goals.state.interrupts).toContain(goals.state.workerLaunches[0]!.threadId);
      const types = yield* activityTypes(id);
      expect(types.indexOf("goal_met")).toBeLessThan(types.indexOf("settled"));
      const again = yield* Effect.flip(engine.markGoalMet({ assessmentId: id, goalId: goal!.id }));
      expect(again.reason).toBe("conflict");
    }).pipe(Effect.provide(goals.layer)),
  );

  const work = harness();
  it.effect("steers and kills running work and shares traces across workers", () =>
    Effect.gen(function* () {
      const id = yield* seed;
      const engine = yield* AssessmentEngine;
      const graph = yield* AssessmentGraphService;
      yield* addIntentsOnFirstRound(work, id, ["map admin", "probe api"]);
      yield* drain(engine.start({ assessmentId: id, modelSelection, workerSlots: 2 }));
      const [first, second] = yield* runs(id);

      yield* graph.recordActivity({
        assessmentId: id,
        type: "fact",
        intentId: first!.intent_id,
        detail: { summary: "login form at /admin" },
      });
      const fromOther = yield* graph.workerTrace({
        assessmentId: id,
        mode: "search",
        query: "/admin",
        intentId: second!.intent_id,
      });
      expect(fromOther.entries.map((entry) => [entry.type, entry.detail])).toEqual([
        ["fact", null],
      ]);
      const own = yield* graph.workerTrace({
        assessmentId: id,
        mode: "search",
        query: "/admin",
        intentId: first!.intent_id,
      });
      expect(own.entries).toHaveLength(0);
      const detail = yield* graph.workerTrace({
        assessmentId: id,
        mode: "get",
        activityId: fromOther.entries[0]!.id,
      });
      expect(detail.entries[0]?.detail).toEqual({ summary: "login form at /admin" });

      yield* engine.steerWork({
        assessmentId: id,
        intentId: first!.intent_id,
        message: "Focus on the password reset flow.",
      });
      expect(work.state.sends[0]).toMatchObject({ threadId: first!.thread_id, mode: "steer" });

      yield* drain(engine.killWork({ assessmentId: id, intentId: second!.intent_id }));
      expect(work.state.interrupts).toEqual([second!.thread_id]);
      const after = yield* runs(id);
      expect(after.find((run) => run.id === second!.id)?.status).toBe("interrupted");
      expect(yield* intentStates(id)).toEqual(["blocked", "running"]);
      expect((yield* engine.status(id)).activeWorkers).toBe(1);
      const types = yield* activityTypes(id);
      expect(types).toContain("worker_steered");
      expect(types).toContain("worker_killed");
    }).pipe(Effect.provide(work.layer)),
  );
});
