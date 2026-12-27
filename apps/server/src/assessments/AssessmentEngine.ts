import {
  AssessmentError,
  AssessmentFallbackModels,
  type Assessment,
  type AssessmentControlInput,
  type AssessmentDeleteInput,
  type AssessmentEngineStartInput,
  type AssessmentEngineState,
  type AssessmentEngineStatus,
  type AssessmentGoalMetInput,
  AssessmentId,
  type AssessmentKillWorkInput,
  type AssessmentNodeSummary,
  type AssessmentStatus,
  type AssessmentSteerWorkInput,
} from "@t3tools/contracts/assessment";
import { CommandId, MessageId, RunId, ThreadId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { AssessmentGraphService } from "./AssessmentGraphService.ts";
import { AssessmentPlanningService } from "./AssessmentPlanningService.ts";
import {
  AssessmentService,
  decodeModelSelectionJson,
  encodeModelSelectionJson,
} from "./AssessmentService.ts";

/**
 * Runs assessments autonomously: one loop per assessment plans rounds when no work is left,
 * fills worker slots from open intents, watches each worker run, and settles on goals or deadline.
 * Server startup must call `recover` once; it resumes assessments that were queued or running.
 */
export class AssessmentEngine extends Context.Service<
  AssessmentEngine,
  {
    readonly start: (
      input: AssessmentEngineStartInput,
    ) => Effect.Effect<Assessment, AssessmentError>;
    readonly control: (input: AssessmentControlInput) => Effect.Effect<Assessment, AssessmentError>;
    /** Soft-deletes the assessment and stops its threads; findings stay. */
    readonly delete: (input: AssessmentDeleteInput) => Effect.Effect<void, AssessmentError>;
    readonly status: (id: AssessmentId) => Effect.Effect<AssessmentEngineStatus, AssessmentError>;
    readonly wake: (id: AssessmentId) => Effect.Effect<void>;
    readonly recover: () => Effect.Effect<void, AssessmentError>;
    readonly markGoalMet: (
      input: AssessmentGoalMetInput,
    ) => Effect.Effect<AssessmentNodeSummary, AssessmentError>;
    /** Interrupts the intent's worker and blocks the intent; what it recorded stays. */
    readonly killWork: (input: AssessmentKillWorkInput) => Effect.Effect<void, AssessmentError>;
    readonly steerWork: (input: AssessmentSteerWorkInput) => Effect.Effect<void, AssessmentError>;
  }
>()("t3/assessments/AssessmentEngine") {}

const ENGINE_HEARTBEAT_MS = 30_000;
/** How long the engine waits after a planner round that left no work before planning again. */
export const PLANNER_IDLE_MS = 60_000;
const WORKER_WATCH_SLICE_MS = 5 * 60_000;
const MAX_WORKER_ATTEMPTS = 3;
export const retryBackoffMs = (attempt: number) => 5_000 * 2 ** Math.max(0, attempt - 1);

const ENGINE_ACTIVE: ReadonlySet<AssessmentStatus> = new Set(["created", "queued", "running"]);

const isAssessmentError = Schema.is(AssessmentError);
const storageError = (cause: unknown) =>
  isAssessmentError(cause) ? cause : new AssessmentError({ reason: "storage", cause });
const withStorageErrors = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, AssessmentError, R> => Effect.mapError(effect, storageError);

const decodeFallbacksJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(AssessmentFallbackModels),
);

const errorText = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

interface EngineRow {
  readonly id: string;
  readonly project_id: string;
  readonly status: AssessmentStatus;
  readonly paused: number;
  readonly stop_requested: number;
  readonly worker_slots: number;
  readonly deadline_at: string | null;
  readonly planner_model_json: string | null;
  readonly worker_model_json: string | null;
  readonly planner_fallback_json: string;
  readonly worker_fallback_json: string;
  readonly planner_thread_id: string | null;
  readonly engine_status: AssessmentEngineState;
  readonly heartbeat_at: string | null;
}

interface RunRow {
  readonly id: string;
  readonly intent_id: string | null;
  readonly thread_id: string;
  readonly run_id: string | null;
  readonly attempt: number;
}

interface WorkCounts {
  readonly goals: number;
  readonly active_goals: number;
  readonly open_intents: number;
  readonly running_intents: number;
}

type TickOutcome =
  | { readonly _tag: "exit" }
  | { readonly _tag: "continue" }
  /** `fresh` ignores wakes that arrived during the tick, so an empty planner round cannot spin. */
  | { readonly _tag: "wait"; readonly ms: number; readonly fresh: boolean };

const EXIT: TickOutcome = { _tag: "exit" };
const CONTINUE: TickOutcome = { _tag: "continue" };
const waitFor = (ms: number, fresh = false): TickOutcome => ({ _tag: "wait", ms, fresh });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const assessments = yield* AssessmentService;
  const graph = yield* AssessmentGraphService;
  const planning = yield* AssessmentPlanningService;
  const threads = yield* ThreadManagement.ThreadManagementService;

  // Both maps close with the layer's scope, interrupting every loop and watcher.
  const engines = yield* FiberMap.make<AssessmentId>();
  const watchers = yield* FiberMap.make<string>();
  const signals = new Map<AssessmentId, Deferred.Deferred<void>>();

  const watcherKey = (id: AssessmentId, runRowId: string) => `${id}\u0000${runRowId}`;
  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const uuid = random.uuidV4().pipe(withStorageErrors);

  const freshSignal = (id: AssessmentId) =>
    Deferred.make<void>().pipe(Effect.tap((signal) => Effect.sync(() => signals.set(id, signal))));

  const wake = Effect.fn("AssessmentEngine.wake")(function* (id: AssessmentId) {
    const signal = signals.get(id) ?? (yield* freshSignal(id));
    yield* Deferred.succeed(signal, undefined);
    const now = yield* nowIso;
    yield* sql`UPDATE assessments SET last_wake_at = ${now} WHERE id = ${id}`.pipe(Effect.ignore);
  });

  const loadRow = (id: AssessmentId) =>
    withStorageErrors(sql<EngineRow>`SELECT id, project_id, status, paused, stop_requested,
        worker_slots, deadline_at, planner_model_json, worker_model_json, planner_fallback_json,
        worker_fallback_json, planner_thread_id, engine_status, heartbeat_at
      FROM assessments WHERE id = ${id} AND deleted_at IS NULL`).pipe(
      Effect.map((rows) => rows[0]),
    );

  const requireRow = (id: AssessmentId) =>
    loadRow(id).pipe(
      Effect.filterOrFail(
        (row): row is EngineRow => row !== undefined,
        () => new AssessmentError({ reason: "not-found" }),
      ),
    );

  const setEngineState = (id: AssessmentId, state: AssessmentEngineState) =>
    withStorageErrors(sql`UPDATE assessments SET engine_status = ${state} WHERE id = ${id}`);

  const counts = (id: AssessmentId) =>
    withStorageErrors(sql<WorkCounts>`SELECT
        COALESCE(SUM(CASE WHEN kind = 'goal' AND state <> 'cancelled' THEN 1 ELSE 0 END), 0) AS goals,
        COALESCE(SUM(CASE WHEN kind = 'goal' AND state = 'active' THEN 1 ELSE 0 END), 0) AS active_goals,
        COALESCE(SUM(CASE WHEN kind = 'intent' AND state = 'open' THEN 1 ELSE 0 END), 0) AS open_intents,
        COALESCE(SUM(CASE WHEN kind = 'intent' AND state = 'running' THEN 1 ELSE 0 END), 0) AS running_intents
      FROM assessment_nodes WHERE assessment_id = ${id}`).pipe(
      Effect.map(
        (rows): WorkCounts =>
          rows[0] ?? { goals: 0, active_goals: 0, open_intents: 0, running_intents: 0 },
      ),
    );

  /** The model to use, then its fallbacks in order. Empty when no model was chosen. */
  const modelChain = Effect.fnUntraced(function* (
    primaryJson: string | null,
    fallbackJson: string,
  ): Effect.fn.Return<ReadonlyArray<ModelSelection>> {
    if (primaryJson === null) return [];
    const primary = yield* decodeModelSelectionJson(primaryJson).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (primary === null) return [];
    const fallbacks = yield* decodeFallbacksJson(fallbackJson).pipe(
      Effect.orElseSucceed((): ReadonlyArray<ModelSelection> => []),
    );
    return [primary, ...fallbacks];
  });

  const record = (
    id: AssessmentId,
    type: string,
    detail?: unknown,
    extra: { readonly intentId?: string; readonly threadId?: string } = {},
  ) =>
    graph
      .recordActivity({
        assessmentId: id,
        type,
        worker: "engine",
        ...(extra.intentId === undefined
          ? {}
          : { nodeId: extra.intentId, intentId: extra.intentId }),
        ...(extra.threadId === undefined ? {} : { threadId: extra.threadId }),
        ...(detail === undefined ? {} : { detail }),
      })
      .pipe(Effect.asVoid);

  const interruptThread = Effect.fn("AssessmentEngine.interruptThread")(function* (
    projectId: string,
    threadId: string,
    reason: string,
  ) {
    const key = yield* uuid;
    yield* threads
      .interruptThread({
        projectId: ProjectId.make(projectId),
        commandId: CommandId.make(`assessment-interrupt:${key}`),
        threadId: ThreadId.make(threadId),
        reason,
      })
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning("assessment engine could not interrupt a thread", {
            threadId,
            error: errorText(cause),
          }),
        ),
      );
  });

  const removeWatchers = (id: AssessmentId) =>
    Effect.forEach(
      [...watchers].map(([key]) => key).filter((key) => key.startsWith(`${id}\u0000`)),
      (key) => FiberMap.remove(watchers, key),
      { discard: true },
    );

  /** Stops all work in flight: running intents go back to `open`, so resume or revive redoes them. */
  const haltWork = Effect.fn("AssessmentEngine.haltWork")(function* (
    id: AssessmentId,
    reason: string,
  ) {
    const row = yield* loadRow(id);
    if (row === undefined) return;
    yield* removeWatchers(id);
    const threadRows = yield* withStorageErrors(sql<{ readonly thread_id: string }>`
        SELECT thread_id FROM assessment_runs WHERE assessment_id = ${id} AND status = 'running'
        UNION
        SELECT thread_id FROM assessment_nodes
          WHERE assessment_id = ${id} AND kind = 'intent' AND state = 'running'
            AND thread_id IS NOT NULL`);
    const intents = yield* withStorageErrors(sql<{ readonly id: string }>`SELECT id
        FROM assessment_nodes WHERE assessment_id = ${id} AND kind = 'intent' AND state = 'running'`);
    const now = yield* nowIso;
    yield* withStorageErrors(sql`UPDATE assessment_runs
        SET status = 'interrupted', finished_at = ${now}, error = ${reason}
        WHERE assessment_id = ${id} AND status = 'running'`);
    yield* withStorageErrors(sql`UPDATE assessment_workers SET status = 'idle', updated_at = ${now}
        WHERE assessment_id = ${id} AND status <> 'idle'`);
    yield* Effect.forEach(
      intents,
      (intent) =>
        graph
          .controlIntent({ assessmentId: id, intentId: intent.id, action: "reset", reason })
          .pipe(
            Effect.catchIf(
              (error) => error.reason === "conflict",
              () => Effect.void,
            ),
          ),
      { discard: true },
    );
    const threadIds = new Set(threadRows.map((thread) => thread.thread_id));
    if (row.planner_thread_id !== null) threadIds.add(row.planner_thread_id);
    yield* Effect.forEach(
      threadIds,
      (threadId) => interruptThread(row.project_id, threadId, `assessment ${reason}`),
      { discard: true },
    );
  });

  const settle = Effect.fn("AssessmentEngine.settle")(function* (
    id: AssessmentId,
    status: "done" | "timeout",
    reason: string,
  ) {
    yield* haltWork(id, reason);
    yield* record(id, status === "timeout" ? "deadline" : "settled", { status, reason });
    const now = yield* nowIso;
    yield* withStorageErrors(sql`UPDATE assessments
        SET status = ${status}, paused = 0, engine_status = 'idle', settled_reason = ${reason},
          completed_at = ${now}, updated_at = ${now}
        WHERE id = ${id} AND deleted_at IS NULL`);
  });

  const finishRun = Effect.fn("AssessmentEngine.finishRun")(function* (
    id: AssessmentId,
    run: RunRow,
    status: string,
    error: string | null,
  ) {
    const now = yield* nowIso;
    const closed = yield* withStorageErrors(sql<{ readonly id: string }>`UPDATE assessment_runs
        SET status = ${status}, finished_at = ${now}, error = ${error}, heartbeat_at = ${now}
        WHERE id = ${run.id} AND status = 'running' RETURNING id`);
    // The halt path already closed this run and owns its intent.
    if (closed.length === 0) return;
    yield* withStorageErrors(sql`UPDATE assessment_workers SET status = 'idle', updated_at = ${now}
        WHERE assessment_id = ${id} AND thread_id = ${run.thread_id} AND status = 'busy'`);
    const intentId = run.intent_id;
    if (intentId === null) return yield* wake(id);
    const intentRows = yield* withStorageErrors(
      sql<{
        readonly state: string;
        readonly thread_id: string | null;
      }>`SELECT state, thread_id FROM assessment_nodes WHERE id = ${intentId}`,
    );
    const intent = intentRows[0];
    // The worker may already have completed or blocked its own intent.
    const ours = intent?.state === "running" && intent.thread_id === run.thread_id;
    const transition = (action: "complete" | "block" | "reset", reason?: string) =>
      graph
        .controlIntent({
          assessmentId: id,
          intentId,
          action,
          threadId: run.thread_id,
          ...(reason === undefined ? {} : { reason }),
        })
        .pipe(
          Effect.catchIf(
            (cause) => cause.reason === "conflict",
            () => Effect.void,
          ),
        );

    if (!ours) return yield* wake(id);
    if (status === "completed") {
      yield* transition("complete");
      return yield* wake(id);
    }
    if (status !== "failed") {
      yield* transition("block", `worker run ${status}`);
      return yield* wake(id);
    }
    const current = yield* loadRow(id);
    const chain =
      current === undefined
        ? []
        : yield* modelChain(current.worker_model_json, current.worker_fallback_json);
    if (run.attempt >= Math.max(MAX_WORKER_ATTEMPTS, chain.length)) {
      yield* transition("block", `worker failed ${run.attempt} times: ${error ?? "run failed"}`);
      return yield* wake(id);
    }
    const backoffMs = retryBackoffMs(run.attempt);
    yield* record(
      id,
      "worker_retry",
      { attempt: run.attempt, backoffMs, error },
      { intentId, threadId: run.thread_id },
    );
    // The slot is free during the backoff; the intent stays running so nothing replans it.
    yield* wake(id);
    yield* Effect.sleep(Duration.millis(backoffMs));
    const row = yield* loadRow(id);
    if (row === undefined || !ENGINE_ACTIVE.has(row.status) || row.paused === 1) return;
    yield* transition("reset", `retry after attempt ${run.attempt}`);
    yield* wake(id);
  });

  const watchRun = Effect.fn("AssessmentEngine.watchRun")(function* (
    id: AssessmentId,
    projectId: string,
    run: RunRow,
  ) {
    while (true) {
      const result = yield* threads
        .waitForThread({
          projectId: ProjectId.make(projectId),
          threadId: ThreadId.make(run.thread_id),
          ...(run.run_id === null ? {} : { runId: RunId.make(run.run_id) }),
          timeoutMs: WORKER_WATCH_SLICE_MS,
        })
        .pipe(
          Effect.map((waited) => ({ waited, error: null as string | null })),
          Effect.catch((cause) => Effect.succeed({ waited: null, error: errorText(cause) })),
        );
      if (result.waited?.timedOut === true) {
        const now = yield* nowIso;
        yield* sql`UPDATE assessment_runs SET heartbeat_at = ${now} WHERE id = ${run.id}`.pipe(
          Effect.ignore,
        );
        continue;
      }
      const status = result.waited?.run?.status ?? "failed";
      return yield* finishRun(id, run, status, result.error).pipe(
        Effect.catch((error) =>
          Effect.logWarning("assessment worker watcher failed", { runId: run.id, error }),
        ),
      );
    }
  });

  const ensureWatchers = Effect.fn("AssessmentEngine.ensureWatchers")(function* (
    id: AssessmentId,
    projectId: string,
  ) {
    const runs = yield* withStorageErrors(sql<RunRow>`SELECT id, intent_id, thread_id, run_id,
          attempt
        FROM assessment_runs WHERE assessment_id = ${id} AND status = 'running'`);
    yield* Effect.forEach(
      runs,
      (run) =>
        FiberMap.run(watchers, watcherKey(id, run.id), watchRun(id, projectId, run), {
          onlyIfMissing: true,
        }),
      { discard: true },
    );
  });

  const dispatchOpen = Effect.fn("AssessmentEngine.dispatchOpen")(function* (
    id: AssessmentId,
    row: EngineRow,
    openCount: number,
  ) {
    const busy = yield* withStorageErrors(sql<{ readonly slot: number }>`SELECT slot
        FROM assessment_workers WHERE assessment_id = ${id} AND status = 'busy'`);
    const busySlots = new Set(busy.map((entry) => entry.slot));
    const capacity = Math.max(0, row.worker_slots - busySlots.size);
    const freeSlots = Array.from({ length: row.worker_slots }, (_, slot) => slot)
      .filter((slot) => !busySlots.has(slot))
      .slice(0, Math.min(capacity, openCount));
    if (freeSlots.length === 0) return waitFor(ENGINE_HEARTBEAT_MS);
    const chain = yield* modelChain(row.worker_model_json, row.worker_fallback_json);
    if (chain.length === 0) {
      yield* record(id, "engine_blocked", { reason: "no worker model" });
      return EXIT;
    }
    const intents = yield* withStorageErrors(sql<{
      readonly id: string;
      readonly failed: number;
    }>`SELECT id, (SELECT COUNT(*) FROM assessment_runs
          WHERE intent_id = assessment_nodes.id AND status = 'failed') AS failed
        FROM assessment_nodes
        WHERE assessment_id = ${id} AND kind = 'intent' AND state = 'open'
        ORDER BY priority DESC, created_at, id LIMIT ${freeSlots.length}`);
    let dispatched = 0;
    for (const [index, intent] of intents.entries()) {
      let outcome: "dispatched" | "skipped" | "failed" = "failed";
      // Each failed attempt moves one model down the chain, and the last one keeps retrying.
      for (const model of chain.slice(Math.min(intent.failed, chain.length - 1))) {
        // Pause waits for a dispatch to finish, so no launched thread goes unrecorded.
        outcome = yield* Effect.uninterruptible(
          planning.dispatchIntent({
            assessmentId: id,
            intentId: intent.id,
            modelSelection: model,
            workerSlot: freeSlots[index]!,
          }),
        ).pipe(
          Effect.as("dispatched" as const),
          Effect.catchIf(
            (error) => error.reason === "conflict",
            () => Effect.succeed("skipped" as const),
          ),
          Effect.catchIf(
            (error) => error.reason === "launch-failed",
            () => Effect.succeed("failed" as const),
          ),
        );
        if (outcome !== "failed") break;
      }
      if (outcome === "failed") {
        yield* ensureWatchers(id, row.project_id);
        return waitFor(ENGINE_HEARTBEAT_MS, true);
      }
      if (outcome === "dispatched") dispatched++;
    }
    yield* ensureWatchers(id, row.project_id);
    return dispatched > 0 ? CONTINUE : waitFor(ENGINE_HEARTBEAT_MS);
  });

  const plan = Effect.fn("AssessmentEngine.plan")(function* (id: AssessmentId, row: EngineRow) {
    const chain = yield* modelChain(row.planner_model_json, row.planner_fallback_json);
    if (chain.length === 0) {
      yield* record(id, "engine_blocked", { reason: "no planner model" });
      return EXIT;
    }
    yield* setEngineState(id, "planning");
    let round: { completed: boolean; error: string | null } = { completed: false, error: null };
    for (const [index, model] of chain.entries()) {
      const result = yield* planning
        .planNextRound({ assessmentId: id, modelSelection: model })
        .pipe(
          Effect.map((planned) => ({
            completed: planned.completed,
            error: null as string | null,
            modelFailed: planned.runStatus === "failed",
          })),
          Effect.catch((error) =>
            Effect.succeed({
              completed: false,
              error: error.message,
              modelFailed: error.reason === "launch-failed",
            }),
          ),
        );
      round = result;
      const after = yield* counts(id);
      if (after.open_intents + after.running_intents > 0) return CONTINUE;
      if (after.goals > 0 && after.active_goals === 0) return CONTINUE;
      const next = chain[index + 1];
      if (!result.modelFailed || next === undefined) break;
      yield* record(id, "planner_fallback", { from: model.model, to: next.model });
    }
    yield* record(id, "planner_idle", {
      completed: round.completed,
      retryInMs: PLANNER_IDLE_MS,
      ...(round.error === null ? {} : { error: round.error }),
    });
    return waitFor(PLANNER_IDLE_MS, true);
  });

  const tick = Effect.fn("AssessmentEngine.tick")(function* (id: AssessmentId) {
    const row = yield* loadRow(id);
    if (row === undefined) return EXIT;
    if (!ENGINE_ACTIVE.has(row.status) || row.paused === 1 || row.stop_requested === 1) {
      yield* setEngineState(id, "idle");
      return EXIT;
    }
    const now = yield* DateTime.now;
    if (row.deadline_at !== null && Date.parse(row.deadline_at) <= DateTime.toEpochMillis(now)) {
      yield* settle(id, "timeout", "deadline");
      return EXIT;
    }
    const nowText = DateTime.formatIso(now);
    yield* withStorageErrors(sql`UPDATE assessments
        SET heartbeat_at = ${nowText}, engine_status = 'running',
          status = CASE WHEN status IN ('created', 'queued') THEN 'running' ELSE status END,
          first_run_at = COALESCE(first_run_at, ${nowText})
        WHERE id = ${id}`);
    const work = yield* counts(id);
    if (work.goals > 0 && work.active_goals === 0) {
      yield* settle(id, "done", "goals_met");
      return EXIT;
    }
    yield* ensureWatchers(id, row.project_id);
    if (work.open_intents > 0) return yield* dispatchOpen(id, row, work.open_intents);
    if (work.running_intents > 0) return waitFor(ENGINE_HEARTBEAT_MS);
    return yield* plan(id, row);
  });

  const loop = Effect.fn("AssessmentEngine.loop")(function* (id: AssessmentId) {
    while (true) {
      const signal = yield* freshSignal(id);
      const outcome = yield* tick(id).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterrupts(cause),
          (cause) =>
            Effect.logWarning("assessment engine tick failed", { assessmentId: id, cause }).pipe(
              Effect.as(waitFor(ENGINE_HEARTBEAT_MS, true)),
            ),
        ),
      );
      if (outcome._tag === "exit") return;
      if (outcome._tag === "continue") continue;
      const row = yield* loadRow(id).pipe(Effect.orElseSucceed(() => undefined));
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const untilDeadline =
        row?.deadline_at == null ? outcome.ms : Math.max(0, Date.parse(row.deadline_at) - now);
      const waitOn = outcome.fresh ? yield* freshSignal(id) : signal;
      yield* setEngineState(id, "waiting").pipe(Effect.ignore);
      yield* Effect.raceFirst(
        Deferred.await(waitOn),
        Effect.sleep(Duration.millis(Math.min(outcome.ms, untilDeadline))),
      );
    }
  });

  const ensureEngine = (id: AssessmentId) =>
    FiberMap.hasUnsafe(engines, id)
      ? wake(id)
      : FiberMap.run(engines, id, loop(id), { onlyIfMissing: true }).pipe(Effect.asVoid);

  const start = Effect.fn("AssessmentEngine.start")(function* (input: AssessmentEngineStartInput) {
    const id = input.assessmentId;
    yield* requireRow(id);
    const modelJson = yield* withStorageErrors(encodeModelSelectionJson(input.modelSelection));
    const now = yield* nowIso;
    yield* withStorageErrors(sql`UPDATE assessments
      SET planner_model_json = ${modelJson}, worker_model_json = ${modelJson},
        worker_slots = COALESCE(${input.workerSlots ?? null}, worker_slots),
        deadline_at = COALESCE(${input.deadlineAt ?? null}, deadline_at),
        status = CASE WHEN status = 'running' THEN 'running' ELSE 'queued' END,
        paused = 0, stop_requested = 0, engine_status = 'queued', completed_at = NULL,
        settled_reason = NULL, archived_at = NULL, updated_at = ${now}
      WHERE id = ${id} AND deleted_at IS NULL`);
    yield* record(id, "engine_started", {
      model: input.modelSelection.model,
      ...(input.workerSlots === undefined ? {} : { workerSlots: input.workerSlots }),
      ...(input.deadlineAt === undefined ? {} : { deadlineAt: input.deadlineAt }),
    });
    yield* ensureEngine(id);
    return yield* assessments.get(id);
  });

  const control = Effect.fn("AssessmentEngine.control")(function* (input: AssessmentControlInput) {
    const id = input.id;
    yield* assessments.control(input);
    if (input.action === "resume") {
      yield* withStorageErrors(sql`UPDATE assessments SET stop_requested = 0, archived_at = NULL
        WHERE id = ${id}`);
      yield* record(id, "engine_resumed");
      const row = yield* requireRow(id);
      if (row.planner_model_json !== null) yield* ensureEngine(id);
      return yield* assessments.get(id);
    }
    // Stopping the loop first means it cannot dispatch while work is being halted.
    yield* FiberMap.remove(engines, id);
    yield* haltWork(id, input.action === "pause" ? "paused" : "stopped");
    yield* withStorageErrors(sql`UPDATE assessments
      SET engine_status = 'idle', stop_requested = ${input.action === "stop" ? 1 : 0}
      WHERE id = ${id}`);
    yield* record(id, input.action === "pause" ? "engine_paused" : "engine_stopped");
    return yield* assessments.get(id);
  });

  const remove = Effect.fn("AssessmentEngine.delete")(function* (input: AssessmentDeleteInput) {
    const id = input.id;
    yield* requireRow(id);
    yield* FiberMap.remove(engines, id);
    yield* haltWork(id, "deleted");
    yield* record(id, "deleted");
    const now = yield* nowIso;
    yield* withStorageErrors(sql`UPDATE assessments
      SET status = 'deleted', deleted_at = ${now}, engine_status = 'idle', stop_requested = 1,
        updated_at = ${now}
      WHERE id = ${id}`);
    signals.delete(id);
  });

  const status = Effect.fn("AssessmentEngine.status")(function* (id: AssessmentId) {
    const row = yield* requireRow(id);
    const work = yield* counts(id);
    const workers = yield* withStorageErrors(sql<{ readonly busy: number }>`SELECT COUNT(*) AS busy
      FROM assessment_workers WHERE assessment_id = ${id} AND status = 'busy'`);
    return {
      assessmentId: id,
      engineStatus: row.engine_status,
      running: FiberMap.hasUnsafe(engines, id),
      activeWorkers: workers[0]?.busy ?? 0,
      openIntents: work.open_intents,
      runningIntents: work.running_intents,
      lastHeartbeatAt: row.heartbeat_at,
    } satisfies AssessmentEngineStatus;
  });

  const recover = Effect.fn("AssessmentEngine.recover")(function* () {
    const rows = yield* withStorageErrors(sql<{
      readonly id: string;
      readonly planner_model_json: string | null;
    }>`SELECT id, planner_model_json FROM assessments
      WHERE status IN ('queued', 'running') AND deleted_at IS NULL ORDER BY created_at, id`);
    for (const row of rows) {
      const id = AssessmentId.make(row.id);
      if (FiberMap.hasUnsafe(engines, id)) continue;
      const now = yield* nowIso;
      const recovered = yield* withStorageErrors(
        sql.withTransaction(
          Effect.gen(function* () {
            const intents = yield* sql<{ readonly id: string }>`UPDATE assessment_nodes
              SET state = 'open', thread_id = NULL, run_id = NULL, updated_at = ${now}
              WHERE assessment_id = ${id} AND kind = 'intent' AND state = 'running'
              RETURNING id`;
            const runs = yield* sql<{ readonly id: string }>`UPDATE assessment_runs
              SET status = 'failed', finished_at = ${now}, error = 'server restarted'
              WHERE assessment_id = ${id} AND status = 'running' RETURNING id`;
            yield* sql`UPDATE assessment_workers SET status = 'idle', updated_at = ${now}
              WHERE assessment_id = ${id}`;
            yield* sql`UPDATE assessments SET engine_status = 'idle' WHERE id = ${id}`;
            return { intentIds: intents.map((intent) => intent.id), staleRuns: runs.length };
          }),
        ),
      );
      yield* record(id, "engine_recovered", recovered);
      if (row.planner_model_json !== null) yield* ensureEngine(id);
    }
  });

  const markGoalMet = Effect.fn("AssessmentEngine.markGoalMet")(function* (
    input: AssessmentGoalMetInput,
  ) {
    const goal = yield* graph.markGoalMet(input);
    yield* wake(input.assessmentId);
    return goal;
  });

  const runningIntent = Effect.fn("AssessmentEngine.runningIntent")(function* (
    assessmentId: AssessmentId,
    intentId: string,
  ) {
    const row = yield* requireRow(assessmentId);
    const rows = yield* withStorageErrors(sql<{
      readonly state: string;
      readonly thread_id: string | null;
    }>`SELECT state, thread_id FROM assessment_nodes
        WHERE id = ${intentId} AND assessment_id = ${assessmentId} AND kind = 'intent'`);
    const intent = rows[0];
    if (intent === undefined) {
      return yield* new AssessmentError({ reason: "not-found", target: intentId });
    }
    if (intent.state !== "running" || intent.thread_id === null) {
      return yield* new AssessmentError({
        reason: "conflict",
        target: `intent ${intentId} is ${intent.state}`,
      });
    }
    return { projectId: row.project_id, threadId: intent.thread_id };
  });

  const killWork = Effect.fn("AssessmentEngine.killWork")(function* (
    input: AssessmentKillWorkInput,
  ) {
    const { projectId, threadId } = yield* runningIntent(input.assessmentId, input.intentId);
    // Blocking first tells the watcher the interruption was deliberate.
    yield* graph.controlIntent({
      assessmentId: input.assessmentId,
      intentId: input.intentId,
      action: "block",
      reason: "killed",
    });
    yield* interruptThread(projectId, threadId, "assessment work killed");
    yield* record(input.assessmentId, "worker_killed", undefined, {
      intentId: input.intentId,
      threadId,
    });
    yield* wake(input.assessmentId);
  });

  const steerWork = Effect.fn("AssessmentEngine.steerWork")(function* (
    input: AssessmentSteerWorkInput,
  ) {
    const { projectId, threadId } = yield* runningIntent(input.assessmentId, input.intentId);
    const key = yield* uuid;
    yield* threads
      .sendToThread({
        projectId: ProjectId.make(projectId),
        commandId: CommandId.make(`assessment-steer:${key}`),
        threadId: ThreadId.make(threadId),
        messageId: MessageId.make(`assessment-steer:${key}`),
        text: input.message,
        attachments: [],
        mode: "steer",
        createdBy: "user",
        creationSource: "web",
      })
      .pipe(
        Effect.mapError(
          (cause) => new AssessmentError({ reason: "conflict", target: "worker run", cause }),
        ),
      );
    yield* record(
      input.assessmentId,
      "worker_steered",
      { message: input.message },
      { intentId: input.intentId, threadId },
    );
  });

  return AssessmentEngine.of({
    start,
    control,
    delete: remove,
    status,
    wake,
    recover,
    markGoalMet,
    killWork,
    steerWork,
  });
});

export const layer: Layer.Layer<
  AssessmentEngine,
  never,
  | AssessmentService
  | AssessmentGraphService
  | AssessmentPlanningService
  | ThreadManagement.ThreadManagementService
  | SqlClient.SqlClient
  | SecureRandom.SecureRandom
> = Layer.effect(AssessmentEngine, make);
