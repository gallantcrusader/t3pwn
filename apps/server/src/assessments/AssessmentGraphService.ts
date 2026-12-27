import {
  AssessmentActivityEntry,
  AssessmentActivityListInput,
  AssessmentActivityListResult,
  AssessmentActivityRecordInput,
  AssessmentConstraint,
  AssessmentConstraintAddInput,
  AssessmentError,
  AssessmentGraph,
  AssessmentGoalMetInput,
  AssessmentGraphInput,
  AssessmentHintInput,
  AssessmentId,
  AssessmentIntentControlInput,
  AssessmentIntentControlResult,
  AssessmentNodeSummary,
  AssessmentTodo,
  AssessmentTodosUpdateInput,
  AssessmentWorkerTraceInput,
  AssessmentWorkerTraceResult,
  type AssessmentIntentAction,
  type AssessmentNodeKind,
} from "@t3tools/contracts/assessment";
import { TargetAssetId } from "@t3tools/contracts/targetAsset";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as NotificationEvents from "../notifications/NotificationEvents.ts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

export class AssessmentGraphService extends Context.Service<
  AssessmentGraphService,
  {
    readonly graph: (
      input: AssessmentGraphInput,
    ) => Effect.Effect<AssessmentGraph, AssessmentError>;
    readonly activity: (
      input: AssessmentActivityListInput,
    ) => Effect.Effect<AssessmentActivityListResult, AssessmentError>;
    readonly recordActivity: (
      input: AssessmentActivityRecordInput,
    ) => Effect.Effect<AssessmentActivityEntry, AssessmentError>;
    readonly addHints: (
      input: AssessmentHintInput,
    ) => Effect.Effect<AssessmentNodeSummary[], AssessmentError>;
    readonly controlIntent: (
      input: AssessmentIntentControlInput,
    ) => Effect.Effect<AssessmentIntentControlResult, AssessmentError>;
    readonly todos: (id: AssessmentId) => Effect.Effect<AssessmentTodo[], AssessmentError>;
    readonly updateTodos: (
      input: AssessmentTodosUpdateInput,
    ) => Effect.Effect<AssessmentTodo[], AssessmentError>;
    readonly listConstraints: (
      id: AssessmentId,
    ) => Effect.Effect<AssessmentConstraint[], AssessmentError>;
    readonly addConstraints: (
      input: AssessmentConstraintAddInput,
    ) => Effect.Effect<AssessmentConstraint[], AssessmentError>;
    /** Marks an active goal met. The engine settles once no goal is active. */
    readonly markGoalMet: (
      input: AssessmentGoalMetInput,
    ) => Effect.Effect<AssessmentNodeSummary, AssessmentError>;
    /** Other workers' recorded steps; list and search leave out `intentId`'s own. */
    readonly workerTrace: (
      input: AssessmentWorkerTraceInput,
    ) => Effect.Effect<AssessmentWorkerTraceResult, AssessmentError>;
  }
>()("t3/assessments/AssessmentGraphService") {}

const DEFAULT_NODE_LIMIT = 200;
const DEFAULT_EDGE_LIMIT = 400;
const DEFAULT_ANCHOR_LIMIT = 400;
const DEFAULT_ACTIVITY_LIMIT = 50;
const DEFAULT_TRACE_LIMIT = 30;

const INTENT_TRANSITIONS: Record<
  AssessmentIntentAction,
  { readonly from: ReadonlyArray<string>; readonly to: string }
> = {
  claim: { from: ["open"], to: "running" },
  complete: { from: ["running"], to: "done" },
  block: { from: ["running"], to: "blocked" },
  cancel: { from: ["open", "running"], to: "cancelled" },
  reset: { from: ["running"], to: "open" },
};

const isAssessmentError = Schema.is(AssessmentError);
const storageError = (cause: unknown) =>
  isAssessmentError(cause) ? cause : new AssessmentError({ reason: "storage", cause });
const withStorageErrors = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, AssessmentError, R> => Effect.mapError(effect, storageError);

const parseJson = (text: string | null): unknown => {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const payloadOf = (text: string): Record<string, unknown> => {
  const value = parseJson(text);
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
};

const summaryOf = (payload: Record<string, unknown>): string =>
  typeof payload.summary === "string"
    ? payload.summary
    : typeof payload.text === "string"
      ? payload.text
      : "";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeGraph = Schema.decodeUnknownEffect(AssessmentGraph);
const decodeActivityList = Schema.decodeUnknownEffect(AssessmentActivityListResult);
const decodeActivityEntry = Schema.decodeUnknownEffect(AssessmentActivityEntry);
const decodeSummary = Schema.decodeUnknownEffect(AssessmentNodeSummary);
const decodeTodos = Schema.decodeUnknownEffect(Schema.Array(AssessmentTodo));
const decodeConstraints = Schema.decodeUnknownEffect(Schema.Array(AssessmentConstraint));
const decodeTrace = Schema.decodeUnknownEffect(AssessmentWorkerTraceResult);

interface NodeRow {
  readonly id: string;
  readonly assessment_id: string;
  readonly kind: AssessmentNodeKind;
  readonly state: string;
  readonly payload_json: string;
  readonly priority: number;
  readonly created_at: string;
}

interface ActivityRow {
  readonly id: number;
  readonly assessment_id: string;
  readonly type: string;
  readonly node_id: string | null;
  readonly intent_id: string | null;
  readonly thread_id: string | null;
  readonly run_id: string | null;
  readonly worker: string;
  readonly detail_json: string | null;
  readonly created_at: string;
}

const toActivityEntry = (row: ActivityRow) => ({
  id: row.id,
  assessmentId: row.assessment_id,
  type: row.type,
  nodeId: row.node_id,
  intentId: row.intent_id,
  threadId: row.thread_id,
  runId: row.run_id,
  worker: row.worker,
  detail: parseJson(row.detail_json),
  createdAt: row.created_at,
});

const toNodeSummary = (
  row: Pick<NodeRow, "id" | "kind" | "state" | "payload_json" | "priority">,
) => {
  const payload = payloadOf(row.payload_json);
  const assetIds = Array.isArray(payload.assetIds)
    ? payload.assetIds.filter((id): id is string => typeof id === "string")
    : [];
  return {
    id: row.id,
    kind: row.kind,
    state: row.state,
    summary: summaryOf(payload),
    priority: row.priority,
    assetIds: assetIds.map((id) => TargetAssetId.make(id)),
  };
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const notificationEvents = yield* Effect.serviceOption(NotificationEvents.NotificationEvents);
  const random = yield* SecureRandom.SecureRandom;

  const requireAssessment = Effect.fn("AssessmentGraphService.requireAssessment")(function* (
    id: AssessmentId,
  ) {
    const rows = yield* withStorageErrors(sql<{ readonly id: string }>`SELECT id FROM assessments
      WHERE id = ${id} AND deleted_at IS NULL`);
    if (rows.length === 0) {
      return yield* new AssessmentError({ reason: "not-found" });
    }
  });

  // Callers own the transaction and the assessment check.
  const insertActivity = Effect.fn("AssessmentGraphService.insertActivity")(function* (
    input: AssessmentActivityRecordInput,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const detailJson = input.detail === undefined ? null : yield* encodeJson(input.detail);
    const rows = yield* sql<ActivityRow>`INSERT INTO assessment_activity
      (assessment_id, node_id, intent_id, thread_id, run_id, type, worker, detail_json, created_at)
      VALUES (${input.assessmentId}, ${input.nodeId ?? null}, ${input.intentId ?? null},
        ${input.threadId ?? null}, ${input.runId ?? null}, ${input.type}, ${input.worker ?? ""},
        ${detailJson}, ${now})
      RETURNING id, assessment_id, type, node_id, intent_id, thread_id, run_id, worker,
        detail_json, created_at`;
    return yield* decodeActivityEntry(toActivityEntry(rows[0]!));
  });

  const graph = Effect.fn("AssessmentGraphService.graph")(function* (input: AssessmentGraphInput) {
    yield* requireAssessment(input.assessmentId);
    const id = input.assessmentId;
    return yield* withStorageErrors(
      sql.withTransaction(
        Effect.gen(function* () {
          const nodes = yield* sql<NodeRow>`SELECT id, assessment_id, kind, state, payload_json,
              priority, created_at
            FROM assessment_nodes WHERE assessment_id = ${id}
            ORDER BY priority DESC, created_at DESC, id
            LIMIT ${input.nodeLimit ?? DEFAULT_NODE_LIMIT}`;
          const nodeIds = new Set(nodes.map((node) => node.id));
          const ids = yield* encodeJson([...nodeIds]);
          const edges = yield* sql<{
            readonly src_id: string;
            readonly rel: string;
            readonly dst_id: string;
          }>`SELECT src_id, rel, dst_id FROM assessment_edges
            WHERE assessment_id = ${id}
              AND src_id IN (SELECT value FROM json_each(${ids}))
              AND dst_id IN (SELECT value FROM json_each(${ids}))
            ORDER BY src_id, rel, dst_id
            LIMIT ${input.edgeLimit ?? DEFAULT_EDGE_LIMIT}`;
          const anchors = yield* sql<{ readonly node_id: string; readonly asset_id: string }>`
            SELECT node_id, asset_id FROM assessment_anchors
            WHERE node_id IN (SELECT value FROM json_each(${ids}))
            ORDER BY node_id, asset_id
            LIMIT ${input.anchorLimit ?? DEFAULT_ANCHOR_LIMIT}`;
          const totals = yield* sql<{
            readonly nodes: number;
            readonly edges: number;
            readonly anchors: number;
          }>`SELECT
              (SELECT COUNT(*) FROM assessment_nodes WHERE assessment_id = ${id}) AS nodes,
              (SELECT COUNT(*) FROM assessment_edges WHERE assessment_id = ${id}) AS edges,
              (SELECT COUNT(*) FROM assessment_anchors a
                JOIN assessment_nodes n ON n.id = a.node_id
                WHERE n.assessment_id = ${id}) AS anchors`;
          return yield* decodeGraph({
            assessmentId: id,
            nodes: nodes.map((node) => ({
              id: node.id,
              kind: node.kind,
              state: node.state,
              summary: summaryOf(payloadOf(node.payload_json)),
              priority: node.priority,
              createdAt: node.created_at,
            })),
            edges: edges.map((edge) => ({
              srcId: edge.src_id,
              rel: edge.rel,
              dstId: edge.dst_id,
            })),
            anchors: anchors.map((anchor) => ({
              nodeId: anchor.node_id,
              assetId: anchor.asset_id,
            })),
            counts: totals[0] ?? { nodes: 0, edges: 0, anchors: 0 },
          });
        }),
      ),
    );
  }, NodeSqliteClient.readOnly);

  const activity = Effect.fn("AssessmentGraphService.activity")(function* (
    input: AssessmentActivityListInput,
  ) {
    yield* requireAssessment(input.assessmentId);
    const limit = input.limit ?? DEFAULT_ACTIVITY_LIMIT;
    const cursor = input.cursor ?? null;
    const rows = yield* withStorageErrors(sql<ActivityRow>`SELECT id, assessment_id, type,
        node_id, intent_id, thread_id, run_id, worker, detail_json, created_at
      FROM assessment_activity
      WHERE assessment_id = ${input.assessmentId} AND (${cursor} IS NULL OR id < ${cursor})
      ORDER BY id DESC LIMIT ${limit + 1}`);
    const page = rows.slice(0, limit);
    return yield* decodeActivityList({
      entries: page.map(toActivityEntry),
      nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
    }).pipe(Effect.mapError(storageError));
  }, NodeSqliteClient.readOnly);

  const recordActivity = Effect.fn("AssessmentGraphService.recordActivity")(function* (
    input: AssessmentActivityRecordInput,
  ) {
    yield* requireAssessment(input.assessmentId);
    return yield* withStorageErrors(insertActivity(input));
  });

  const addHints = Effect.fn("AssessmentGraphService.addHints")(function* (
    input: AssessmentHintInput,
  ) {
    yield* requireAssessment(input.assessmentId);
    return yield* withStorageErrors(
      sql.withTransaction(
        Effect.gen(function* () {
          const created: AssessmentNodeSummary[] = [];
          for (const hint of input.hints) {
            const now = DateTime.formatIso(yield* DateTime.now);
            const id = yield* random.uuidV4();
            const assetIds = hint.assetIds ?? [];
            const payloadJson = yield* encodeJson({ text: hint.text, assetIds });
            yield* sql`INSERT INTO assessment_nodes
              (id, assessment_id, kind, state, payload_json, priority, created_at, updated_at)
              VALUES (${id}, ${input.assessmentId}, 'hint', 'active',
                ${payloadJson}, 5, ${now}, ${now})`;
            for (const assetId of assetIds) {
              yield* sql`INSERT INTO assessment_anchors (node_id, asset_id)
                VALUES (${id}, ${assetId}) ON CONFLICT DO NOTHING`;
            }
            yield* insertActivity({
              assessmentId: input.assessmentId,
              type: "hint",
              nodeId: id,
              detail: { text: hint.text, assetIds },
            });
            created.push({
              id,
              kind: "hint",
              state: "active",
              summary: hint.text,
              priority: 5,
              assetIds,
            });
          }
          return created;
        }),
      ),
    );
  });

  const controlIntent = Effect.fn("AssessmentGraphService.controlIntent")(function* (
    input: AssessmentIntentControlInput,
  ) {
    yield* requireAssessment(input.assessmentId);
    const transition = INTENT_TRANSITIONS[input.action];
    return yield* withStorageErrors(
      sql.withTransaction(
        Effect.gen(function* () {
          const existing = yield* sql<Pick<NodeRow, "assessment_id" | "kind" | "state">>`
            SELECT assessment_id, kind, state FROM assessment_nodes WHERE id = ${input.intentId}`;
          const node = existing[0];
          if (node === undefined) {
            return yield* new AssessmentError({ reason: "not-found", target: input.intentId });
          }
          if (node.assessment_id !== input.assessmentId || node.kind !== "intent") {
            return yield* new AssessmentError({ reason: "invalid", target: input.intentId });
          }
          const now = DateTime.formatIso(yield* DateTime.now);
          const clearsWorker = input.action === "reset" ? 1 : 0;
          // A single conditional UPDATE so concurrent claimers cannot both win.
          const updated = yield* sql<NodeRow>`UPDATE assessment_nodes
            SET state = ${transition.to},
              thread_id = CASE WHEN ${clearsWorker} = 1 THEN NULL
                ELSE COALESCE(${input.threadId ?? null}, thread_id) END,
              run_id = CASE WHEN ${clearsWorker} = 1 THEN NULL
                ELSE COALESCE(${input.runId ?? null}, run_id) END,
              updated_at = ${now}
            WHERE id = ${input.intentId} AND assessment_id = ${input.assessmentId}
              AND kind = 'intent' AND state IN ${sql.in(transition.from)}
            RETURNING id, assessment_id, kind, state, payload_json, priority, created_at`;
          const row = updated[0];
          if (row === undefined) {
            return yield* new AssessmentError({
              reason: "conflict",
              target: `intent ${input.intentId} is ${node.state}, cannot ${input.action}`,
            });
          }
          const entry = yield* insertActivity({
            assessmentId: input.assessmentId,
            type: "intent",
            nodeId: input.intentId,
            intentId: input.intentId,
            threadId: input.threadId,
            runId: input.runId,
            detail: {
              action: input.action,
              from: node.state,
              to: transition.to,
              ...(input.summary === undefined ? {} : { summary: input.summary }),
              ...(input.reason === undefined ? {} : { reason: input.reason }),
            },
          });
          const intent = yield* decodeSummary(toNodeSummary(row));
          if (input.action === "block") {
            const events = Option.getOrUndefined(notificationEvents);
            if (events !== undefined) {
              const assessments = yield* sql<{
                readonly projectId: string;
                readonly title: string;
              }>`SELECT project_id AS "projectId", title FROM assessments WHERE id = ${input.assessmentId}`;
              const assessment = assessments[0];
              if (assessment !== undefined) {
                yield* events
                  .recordAssessmentBlocked({
                    projectId: assessment.projectId as never,
                    assessmentId: input.assessmentId,
                    title: assessment.title,
                    intentId: input.intentId,
                    reason: input.reason ?? input.summary ?? intent.summary,
                  })
                  .pipe(Effect.ignore);
              }
            }
          }
          return { intent, activityId: entry.id };
        }),
      ),
    );
  });

  const todos = Effect.fn("AssessmentGraphService.todos")(function* (id: AssessmentId) {
    yield* requireAssessment(id);
    const rows = yield* withStorageErrors(sql<AssessmentTodo>`SELECT position, text, status
      FROM assessment_todos WHERE assessment_id = ${id} ORDER BY position`);
    return yield* decodeTodos(rows).pipe(
      Effect.map((list) => [...list]),
      Effect.mapError(storageError),
    );
  }, NodeSqliteClient.readOnly);

  const updateTodos = Effect.fn("AssessmentGraphService.updateTodos")(function* (
    input: AssessmentTodosUpdateInput,
  ) {
    yield* requireAssessment(input.assessmentId);
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* withStorageErrors(
      sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`DELETE FROM assessment_todos WHERE assessment_id = ${input.assessmentId}`;
          for (const [position, todo] of input.todos.entries()) {
            yield* sql`INSERT INTO assessment_todos
              (assessment_id, position, text, status, updated_at)
              VALUES (${input.assessmentId}, ${position}, ${todo.text}, ${todo.status}, ${now})`;
          }
        }),
      ),
    );
    return input.todos.map((todo, position) => ({ position, ...todo }));
  });

  const listConstraints = Effect.fn("AssessmentGraphService.listConstraints")(function* (
    id: AssessmentId,
  ) {
    yield* requireAssessment(id);
    const rows = yield* withStorageErrors(sql<{
      readonly id: string;
      readonly assessment_id: string;
      readonly type: string;
      readonly text: string;
      readonly created_at: string;
    }>`SELECT id, assessment_id, type, text, created_at FROM assessment_constraints
      WHERE assessment_id = ${id} ORDER BY created_at, rowid`);
    return yield* decodeConstraints(
      rows.map((row) => ({
        id: row.id,
        assessmentId: row.assessment_id,
        type: row.type,
        text: row.text,
        createdAt: row.created_at,
      })),
    ).pipe(
      Effect.map((list) => [...list]),
      Effect.mapError(storageError),
    );
  }, NodeSqliteClient.readOnly);

  const addConstraints = Effect.fn("AssessmentGraphService.addConstraints")(function* (
    input: AssessmentConstraintAddInput,
  ) {
    yield* requireAssessment(input.assessmentId);
    return yield* withStorageErrors(
      sql.withTransaction(
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          const created: AssessmentConstraint[] = [];
          for (const constraint of input.constraints) {
            const id = yield* random.uuidV4();
            yield* sql`INSERT INTO assessment_constraints (id, assessment_id, type, text, created_at)
              VALUES (${id}, ${input.assessmentId}, ${constraint.type}, ${constraint.text}, ${now})`;
            yield* insertActivity({
              assessmentId: input.assessmentId,
              type: "constraint",
              detail: { id, type: constraint.type, text: constraint.text },
            });
            created.push({
              id,
              assessmentId: input.assessmentId,
              type: constraint.type,
              text: constraint.text,
              createdAt: now,
            });
          }
          return created;
        }),
      ),
    );
  });

  const markGoalMet = Effect.fn("AssessmentGraphService.markGoalMet")(function* (
    input: AssessmentGoalMetInput,
  ) {
    yield* requireAssessment(input.assessmentId);
    return yield* withStorageErrors(
      sql.withTransaction(
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          const updated = yield* sql<NodeRow>`UPDATE assessment_nodes
            SET state = 'met', updated_at = ${now}
            WHERE id = ${input.goalId} AND assessment_id = ${input.assessmentId}
              AND kind = 'goal' AND state = 'active'
            RETURNING id, assessment_id, kind, state, payload_json, priority, created_at`;
          const row = updated[0];
          if (row === undefined) {
            const existing = yield* sql<Pick<NodeRow, "kind" | "state">>`SELECT kind, state
              FROM assessment_nodes
              WHERE id = ${input.goalId} AND assessment_id = ${input.assessmentId}`;
            const node = existing[0];
            return yield* node === undefined || node.kind !== "goal"
              ? new AssessmentError({ reason: "not-found", target: input.goalId })
              : new AssessmentError({
                  reason: "conflict",
                  target: `goal ${input.goalId} is ${node.state}`,
                });
          }
          yield* insertActivity({
            assessmentId: input.assessmentId,
            type: "goal_met",
            nodeId: input.goalId,
            ...(input.evidence === undefined ? {} : { detail: { evidence: input.evidence } }),
          });
          return yield* decodeSummary(toNodeSummary(row));
        }),
      ),
    );
  });

  const workerTrace = Effect.fn("AssessmentGraphService.workerTrace")(function* (
    input: AssessmentWorkerTraceInput,
  ) {
    yield* requireAssessment(input.assessmentId);
    const limit = input.limit ?? DEFAULT_TRACE_LIMIT;
    const ownIntent = input.intentId ?? null;
    if (input.mode === "get") {
      if (input.activityId === undefined) {
        return yield* new AssessmentError({ reason: "invalid", target: "activityId is required" });
      }
      const rows = yield* withStorageErrors(sql<ActivityRow>`SELECT id, assessment_id, type,
          node_id, intent_id, thread_id, run_id, worker, detail_json, created_at
        FROM assessment_activity
        WHERE assessment_id = ${input.assessmentId} AND id = ${input.activityId}`);
      return yield* decodeTrace({ entries: rows.map(toActivityEntry) }).pipe(
        Effect.mapError(storageError),
      );
    }
    if (input.mode === "search" && input.query === undefined) {
      return yield* new AssessmentError({ reason: "invalid", target: "query is required" });
    }
    // List and search return summary columns only; `get` fetches one entry's detail.
    const pattern = input.query === undefined ? null : `%${input.query}%`;
    const rows = yield* withStorageErrors(sql<Omit<ActivityRow, "detail_json">>`
      SELECT a.id, a.assessment_id, a.type, a.node_id, a.intent_id, a.thread_id, a.run_id,
        a.worker, a.created_at
      FROM assessment_activity a
      JOIN assessment_nodes n ON n.id = a.intent_id AND n.kind = 'intent'
      WHERE a.assessment_id = ${input.assessmentId}
        AND (${ownIntent} IS NULL OR a.intent_id <> ${ownIntent})
        AND (${pattern} IS NULL OR a.type LIKE ${pattern} OR a.detail_json LIKE ${pattern}
          OR n.payload_json LIKE ${pattern})
      ORDER BY a.id DESC LIMIT ${limit}`);
    return yield* decodeTrace({
      entries: rows.map((row) => toActivityEntry({ ...row, detail_json: null })),
    }).pipe(Effect.mapError(storageError));
  }, NodeSqliteClient.readOnly);

  return AssessmentGraphService.of({
    graph,
    activity,
    recordActivity,
    addHints,
    controlIntent,
    todos,
    updateTodos,
    listConstraints,
    addConstraints,
    markGoalMet,
    workerTrace,
  });
});

export const layer: Layer.Layer<
  AssessmentGraphService,
  never,
  SqlClient.SqlClient | SecureRandom.SecureRandom
> = Layer.effect(AssessmentGraphService, make);
