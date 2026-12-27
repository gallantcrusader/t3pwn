import {
  AssessmentDispatchInput,
  AssessmentDispatchResult,
  AssessmentError,
  AssessmentPlanInput,
  AssessmentPlanResult,
  type Assessment,
  type AssessmentNodeSummary,
} from "@t3tools/contracts/assessment";
import { CommandId, MessageId, type RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { TargetAssetId } from "@t3tools/contracts/targetAsset";
import { type OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import {
  assessmentPlannerTag,
  assessmentTag,
  assessmentWorkerTag,
} from "@t3tools/shared/assessmentTags";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { AssessmentGraphService } from "./AssessmentGraphService.ts";
import { buildPlannerPrompt, buildWorkerPrompt } from "./AssessmentPromptService.ts";
import { AssessmentService, encodeModelSelectionJson } from "./AssessmentService.ts";

export class AssessmentPlanningService extends Context.Service<
  AssessmentPlanningService,
  {
    /** Runs one planner round synchronously: sends the round's prompt and waits, bounded, for it to end. */
    readonly planNextRound: (
      input: AssessmentPlanInput,
    ) => Effect.Effect<AssessmentPlanResult, AssessmentError>;
    /**
     * Claims one open intent and starts a worker for it, recording an `assessment_runs` row.
     * With `workerSlot`, the slot's existing worker thread is reused with a fresh context.
     */
    readonly dispatchIntent: (
      input: AssessmentDispatchInput,
    ) => Effect.Effect<AssessmentDispatchResult, AssessmentError>;
  }
>()("t3/assessments/AssessmentPlanningService") {}

const PLANNER_ROUND_TIMEOUT_MS = 10 * 60_000;

const PLANNABLE: ReadonlySet<Assessment["status"]> = new Set([
  "created",
  "queued",
  "running",
  "settling",
]);

const isAssessmentError = Schema.is(AssessmentError);
const storageError = (cause: unknown) =>
  isAssessmentError(cause) ? cause : new AssessmentError({ reason: "storage", cause });
const withStorageErrors = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, AssessmentError, R> => Effect.mapError(effect, storageError);

const errorText = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const requireActive = (assessment: Assessment) => {
  if (assessment.paused || assessment.status === "paused") {
    return Effect.fail(new AssessmentError({ reason: "conflict", target: "assessment is paused" }));
  }
  if (!PLANNABLE.has(assessment.status)) {
    return Effect.fail(
      new AssessmentError({ reason: "invalid", target: `assessment is ${assessment.status}` }),
    );
  }
  return Effect.void;
};

const latestRun = (runs: ReadonlyArray<OrchestrationV2Run>): OrchestrationV2Run | undefined =>
  runs.reduce<OrchestrationV2Run | undefined>(
    (latest, run) => (latest === undefined || run.ordinal > latest.ordinal ? run : latest),
    undefined,
  );

const parsePayload = (text: string): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

const summarizeIntentRow = (row: {
  readonly id: string;
  readonly state: string;
  readonly payload_json: string;
  readonly priority: number;
}): AssessmentNodeSummary => {
  const payload = parsePayload(row.payload_json);
  const assetIds = Array.isArray(payload.assetIds)
    ? payload.assetIds.filter((id): id is string => typeof id === "string")
    : [];
  return {
    id: row.id,
    kind: "intent",
    state: row.state,
    summary: typeof payload.summary === "string" ? payload.summary : "",
    priority: row.priority,
    assetIds: assetIds.map((id) => TargetAssetId.make(id)),
  };
};

const make = Effect.gen(function* () {
  const assessments = yield* AssessmentService;
  const graph = yield* AssessmentGraphService;
  const launcher = yield* ThreadLaunch.ThreadLaunchService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;

  const uuid = random.uuidV4().pipe(withStorageErrors);

  const planNextRound = Effect.fn("AssessmentPlanningService.planNextRound")(function* (
    input: AssessmentPlanInput,
  ) {
    const assessment = yield* assessments.get(input.assessmentId);
    yield* requireActive(assessment);
    const id = assessment.id;
    const round = assessment.plannerRound + 1;
    const [overview, targets, constraints, todos, additions] = yield* Effect.all([
      assessments.overview(id),
      assessments.listTargets(id),
      graph.listConstraints(id),
      graph.todos(id),
      assessments.promptAdditions(id, "planner"),
    ]);
    const prompt = buildPlannerPrompt({ overview, targets, constraints, todos, round, additions });

    // Claiming the round first means two concurrent calls cannot both start a planner thread.
    const claimed = yield* withStorageErrors(sql<{
      readonly planner_thread_id: string | null;
    }>`UPDATE assessments SET planner_round = ${round}
      WHERE id = ${id} AND planner_round = ${assessment.plannerRound} AND deleted_at IS NULL
      RETURNING planner_thread_id`);
    if (claimed[0] === undefined) {
      return yield* new AssessmentError({
        reason: "conflict",
        target: `planner round ${round} already started`,
      });
    }
    const existingThreadId = claimed[0].planner_thread_id;
    const key = yield* uuid;
    const commandId = CommandId.make(`assessment-planner:${key}`);
    const threadId = ThreadId.make(existingThreadId ?? key);
    const modes = {
      runtimeMode: input.runtimeMode ?? "full-access",
      interactionMode: input.interactionMode ?? "default",
    } as const;

    const launchFailed = (cause: unknown) =>
      new AssessmentError({ reason: "launch-failed", target: "planner thread", cause });
    const start: Effect.Effect<RunId | null, AssessmentError> =
      existingThreadId === null
        ? launcher
            .launch({
              commandId,
              threadId,
              projectId: assessment.projectId,
              title: `Assessment planner · ${assessment.title}`,
              titleRenamed: true,
              tags: [assessmentTag(id), assessmentPlannerTag(id)],
              modelSelection: input.modelSelection,
              ...modes,
              workspaceStrategy: { type: "root" },
              createdBy: "user",
              creationSource: "web",
              initialMessage: { text: prompt, attachments: [] },
            })
            .pipe(
              Effect.map((result) => latestRun(result.projection.runs)?.id ?? null),
              Effect.mapError(launchFailed),
            )
        : threads
            .sendToThread({
              projectId: assessment.projectId,
              commandId,
              threadId,
              messageId: MessageId.make(`assessment-planner:${key}`),
              text: prompt,
              attachments: [],
              modelSelection: input.modelSelection,
              mode: "auto",
              freshContext: true,
              createdBy: "user",
              creationSource: "web",
            })
            .pipe(
              Effect.map((result) => result.run.id),
              Effect.mapError(launchFailed),
            );
    const started = yield* start.pipe(
      Effect.tapError((error) =>
        Effect.gen(function* () {
          yield* withStorageErrors(sql`UPDATE assessments SET planner_round = ${assessment.plannerRound}
            WHERE id = ${id} AND planner_round = ${round}`);
          yield* graph.recordActivity({
            assessmentId: id,
            type: "round_failed",
            threadId,
            worker: "planner",
            detail: { round, error: errorText(error.cause) },
          });
        }),
      ),
    );

    const now = DateTime.formatIso(yield* DateTime.now);
    yield* withStorageErrors(sql`UPDATE assessments
      SET planner_thread_id = COALESCE(planner_thread_id, ${threadId}),
        status = CASE WHEN status = 'created' THEN 'running' ELSE status END,
        updated_at = ${now}
      WHERE id = ${id}`);
    yield* graph.recordActivity({
      assessmentId: id,
      type: "round_started",
      threadId,
      ...(started === null ? {} : { runId: started }),
      worker: "planner",
      detail: {
        round,
        newThread: existingThreadId === null,
        openIntents: overview.counts.openIntents,
        targets: targets.length,
        promptChars: prompt.length,
      },
    });

    const waited = yield* threads
      .waitForThread({
        projectId: assessment.projectId,
        threadId,
        ...(started === null ? {} : { runId: started }),
        timeoutMs: PLANNER_ROUND_TIMEOUT_MS,
      })
      .pipe(
        Effect.map((result) => ({
          runId: result.run?.id ?? started,
          status: result.run?.status ?? null,
          timedOut: result.timedOut,
          error: null as string | null,
        })),
        Effect.catch((cause) =>
          Effect.succeed({
            runId: started,
            status: null,
            timedOut: false,
            error: errorText(cause),
          }),
        ),
      );
    const completed = !waited.timedOut && waited.status === "completed";
    yield* graph.recordActivity({
      assessmentId: id,
      type: "round_finished",
      threadId,
      ...(waited.runId === null ? {} : { runId: waited.runId }),
      worker: "planner",
      detail: {
        round,
        completed,
        timedOut: waited.timedOut,
        runStatus: waited.status,
        ...(waited.error === null ? {} : { error: waited.error }),
      },
    });
    return {
      assessmentId: id,
      round,
      threadId,
      runId: waited.runId,
      completed,
      runStatus: waited.timedOut ? null : waited.status,
    };
  });

  const dispatchIntent = Effect.fn("AssessmentPlanningService.dispatchIntent")(function* (
    input: AssessmentDispatchInput,
  ) {
    const assessment = yield* assessments.get(input.assessmentId);
    yield* requireActive(assessment);
    const id = assessment.id;
    const rows = yield* withStorageErrors(sql<{
      readonly id: string;
      readonly kind: string;
      readonly state: string;
      readonly payload_json: string;
      readonly priority: number;
    }>`SELECT id, kind, state, payload_json, priority FROM assessment_nodes
      WHERE id = ${input.intentId} AND assessment_id = ${id}`);
    const row = rows[0];
    if (row === undefined || row.kind !== "intent") {
      return yield* new AssessmentError({ reason: "not-found", target: input.intentId });
    }
    if (row.state !== "open") {
      return yield* new AssessmentError({
        reason: "conflict",
        target: `intent ${input.intentId} is ${row.state}`,
      });
    }
    const [overview, targets, constraints, todos, additions] = yield* Effect.all([
      assessments.overview(id),
      assessments.listTargets(id),
      graph.listConstraints(id),
      graph.todos(id),
      assessments.promptAdditions(id, "worker"),
    ]);
    const intent = summarizeIntentRow(row);
    const prompt = buildWorkerPrompt({
      assessment,
      intent,
      targets,
      hints: overview.hints,
      constraints,
      todos,
      additions,
    });
    const slot = input.workerSlot;
    const slotRows =
      slot === undefined
        ? []
        : yield* withStorageErrors(sql<{ readonly thread_id: string }>`SELECT thread_id
            FROM assessment_workers WHERE assessment_id = ${id} AND slot = ${slot}`);
    const reusedThreadId = slotRows[0] === undefined ? null : ThreadId.make(slotRows[0].thread_id);
    const key = yield* uuid;
    const freshThreadId = ThreadId.make(key);
    const claimThreadId = reusedThreadId ?? freshThreadId;

    // Claim before launch: a fast worker may report completion before launch returns.
    const claimed = yield* graph.controlIntent({
      assessmentId: id,
      intentId: intent.id,
      action: "claim",
      threadId: claimThreadId,
    });
    const title = `Assessment worker · ${intent.summary.slice(0, 80) || intent.id}`;
    const launchFresh = launcher
      .launch({
        commandId: CommandId.make(`assessment-worker:${key}`),
        threadId: freshThreadId,
        projectId: assessment.projectId,
        title: slot === undefined ? title : `Assessment worker ${slot + 1} · ${assessment.title}`,
        titleRenamed: true,
        tags: [assessmentTag(id), assessmentWorkerTag(id)],
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode ?? "full-access",
        interactionMode: input.interactionMode ?? "default",
        workspaceStrategy: { type: "root" },
        createdBy: "user",
        creationSource: "web",
        initialMessage: { text: prompt, attachments: [] },
      })
      .pipe(
        Effect.map((result) => ({
          threadId: freshThreadId,
          runId: latestRun(result.projection.runs)?.id ?? null,
        })),
      );
    const start =
      reusedThreadId === null
        ? launchFresh
        : threads
            .sendToThread({
              projectId: assessment.projectId,
              commandId: CommandId.make(`assessment-worker-send:${key}`),
              threadId: reusedThreadId,
              messageId: MessageId.make(`assessment-worker:${key}`),
              text: prompt,
              attachments: [],
              modelSelection: input.modelSelection,
              mode: "auto",
              freshContext: true,
              createdBy: "user",
              creationSource: "web",
            })
            .pipe(
              Effect.map((result) => ({ threadId: reusedThreadId, runId: result.run.id })),
              // A slot thread that was archived or deleted gets replaced.
              Effect.catch(() =>
                withStorageErrors(sql`UPDATE assessment_nodes SET thread_id = ${freshThreadId}
                  WHERE id = ${intent.id} AND state = 'running'`).pipe(Effect.andThen(launchFresh)),
              ),
            );
    const { threadId, runId } = yield* start.pipe(
      Effect.catch((cause) =>
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* withStorageErrors(sql`UPDATE assessment_nodes
            SET state = 'open', thread_id = NULL, run_id = NULL, updated_at = ${now}
            WHERE id = ${intent.id} AND state = 'running'
              AND thread_id IN (${claimThreadId}, ${freshThreadId})`);
          yield* graph.recordActivity({
            assessmentId: id,
            type: "intent_dispatch_failed",
            nodeId: intent.id,
            intentId: intent.id,
            threadId: claimThreadId,
            worker: "worker",
            detail: { error: errorText(cause), ...(slot === undefined ? {} : { slot }) },
          });
          return yield* new AssessmentError({
            reason: "launch-failed",
            target: "worker thread",
            cause,
          });
        }),
      ),
    );
    const modelJson = yield* withStorageErrors(encodeModelSelectionJson(input.modelSelection));
    const runRowId = yield* uuid;
    const attempt = yield* withStorageErrors(
      sql.withTransaction(
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          if (runId !== null) {
            yield* sql`UPDATE assessment_nodes SET run_id = ${runId}
              WHERE id = ${intent.id} AND thread_id = ${threadId}`;
          }
          const failed = yield* sql<{ readonly failed: number }>`SELECT COUNT(*) AS failed
            FROM assessment_runs WHERE intent_id = ${intent.id} AND status = 'failed'`;
          const attempt = (failed[0]?.failed ?? 0) + 1;
          yield* sql`INSERT INTO assessment_runs (id, assessment_id, intent_id, thread_id, run_id,
              status, started_at, attempt, worker_slot, heartbeat_at, model_json)
            VALUES (${runRowId}, ${id}, ${intent.id}, ${threadId}, ${runId}, 'running', ${now},
              ${attempt}, ${slot ?? null}, ${now}, ${modelJson})`;
          if (slot !== undefined) {
            yield* sql`INSERT INTO assessment_workers
                (assessment_id, slot, thread_id, model_json, status, created_at, updated_at)
              VALUES (${id}, ${slot}, ${threadId}, ${modelJson}, 'busy', ${now}, ${now})
              ON CONFLICT (assessment_id, slot) DO UPDATE SET thread_id = excluded.thread_id,
                model_json = excluded.model_json, status = 'busy', updated_at = excluded.updated_at`;
          }
          return attempt;
        }),
      ),
    );
    yield* graph.recordActivity({
      assessmentId: id,
      type: "intent_dispatched",
      nodeId: intent.id,
      intentId: intent.id,
      threadId,
      ...(runId === null ? {} : { runId }),
      worker: slot === undefined ? "worker" : `worker:${slot}`,
      detail: {
        summary: intent.summary,
        model: input.modelSelection.model,
        attempt,
        ...(slot === undefined ? {} : { slot, reusedThread: threadId === reusedThreadId }),
      },
    });
    return { assessmentId: id, intent: claimed.intent, threadId, runId };
  });

  return AssessmentPlanningService.of({ planNextRound, dispatchIntent });
});

export const layer: Layer.Layer<
  AssessmentPlanningService,
  never,
  | AssessmentService
  | AssessmentGraphService
  | ThreadLaunch.ThreadLaunchService
  | ThreadManagement.ThreadManagementService
  | SqlClient.SqlClient
  | SecureRandom.SecureRandom
> = Layer.effect(AssessmentPlanningService, make);
