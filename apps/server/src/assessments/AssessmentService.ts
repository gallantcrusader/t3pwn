import {
  Assessment,
  AssessmentControlInput,
  AssessmentCreateInput,
  AssessmentError,
  AssessmentFactInput,
  AssessmentGoalInput,
  AssessmentId,
  AssessmentIntentInput,
  AssessmentListInput,
  AssessmentListResult,
  AssessmentNodeSummary,
  AssessmentOverview,
  AssessmentTarget,
  AssessmentTargetAddInput,
  TargetAssetId,
  type AssessmentNodeKind,
  type AssessmentStatus,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

export class AssessmentService extends Context.Service<
  AssessmentService,
  {
    readonly create: (input: AssessmentCreateInput) => Effect.Effect<Assessment, AssessmentError>;
    readonly list: (
      input: AssessmentListInput,
    ) => Effect.Effect<AssessmentListResult, AssessmentError>;
    readonly get: (id: AssessmentId) => Effect.Effect<Assessment, AssessmentError>;
    readonly control: (input: AssessmentControlInput) => Effect.Effect<Assessment, AssessmentError>;
    readonly addTargets: (
      input: AssessmentTargetAddInput,
    ) => Effect.Effect<AssessmentTarget[], AssessmentError>;
    readonly listTargets: (id: AssessmentId) => Effect.Effect<AssessmentTarget[], AssessmentError>;
    readonly overview: (id: AssessmentId) => Effect.Effect<AssessmentOverview, AssessmentError>;
    readonly addGoals: (
      input: AssessmentGoalInput,
    ) => Effect.Effect<AssessmentNodeSummary[], AssessmentError>;
    readonly addIntents: (
      input: AssessmentIntentInput,
    ) => Effect.Effect<AssessmentNodeSummary[], AssessmentError>;
    readonly recordFact: (
      input: AssessmentFactInput,
    ) => Effect.Effect<AssessmentNodeSummary, AssessmentError>;
  }
>()("t3/assessments/AssessmentService") {}

const isAssessmentError = Schema.is(AssessmentError);
const storageError = (cause: unknown) =>
  isAssessmentError(cause) ? cause : new AssessmentError({ reason: "storage", cause });

const withStorageErrors = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, AssessmentError, R> => Effect.mapError(effect, storageError);

const jsonText = (value: unknown): string => JSON.stringify(value);
const parseJson = <A>(text: string, fallback: A): A => {
  try {
    return JSON.parse(text) as A;
  } catch {
    return fallback;
  }
};

const decodeAssessment = Schema.decodeUnknownEffect(Assessment);
const decodeTarget = Schema.decodeUnknownEffect(AssessmentTarget);
const decodeSummaries = Schema.decodeUnknownEffect(Schema.Array(AssessmentNodeSummary));
const decodeOverview = Schema.decodeUnknownEffect(AssessmentOverview);

interface AssessmentRow {
  readonly id: string;
  readonly project_id: string;
  readonly title: string;
  readonly description: string;
  readonly goal: string;
  readonly status: AssessmentStatus;
  readonly paused: number;
  readonly coverage_enabled: number;
  readonly planner_round: number;
  readonly worker_slots: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface NodeRow {
  readonly id: string;
  readonly kind: AssessmentNodeKind;
  readonly state: string;
  readonly payload_json: string;
  readonly priority: number;
}

interface TargetRow {
  readonly id: string;
  readonly assessment_id: string;
  readonly kind: AssessmentTarget["kind"];
  readonly value: string;
  readonly asset_id: string | null;
  readonly source: AssessmentTarget["source"];
  readonly reason: string;
  readonly created_at: string;
}

const toAssessment = (row: AssessmentRow) =>
  decodeAssessment({
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    description: row.description,
    goal: row.goal,
    status: row.status,
    paused: row.paused === 1,
    coverageEnabled: row.coverage_enabled === 1,
    plannerRound: row.planner_round,
    workerSlots: row.worker_slots,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }).pipe(Effect.mapError(storageError));

const summarizeNode = (row: NodeRow): AssessmentNodeSummary => {
  const payload = parseJson<Record<string, unknown>>(row.payload_json, {});
  const summary =
    typeof payload.summary === "string"
      ? payload.summary
      : typeof payload.text === "string"
        ? payload.text
        : "";
  const assetIds = Array.isArray(payload.assetIds)
    ? payload.assetIds.filter((id): id is string => typeof id === "string")
    : [];
  return {
    id: row.id,
    kind: row.kind,
    state: row.state,
    summary,
    priority: row.priority,
    assetIds: assetIds.map((id) => TargetAssetId.make(id)),
  };
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;

  const requireAssessment = Effect.fn("AssessmentService.requireAssessment")(function* (
    id: AssessmentId,
  ) {
    const rows = yield* withStorageErrors(sql<AssessmentRow>`SELECT * FROM assessments
      WHERE id = ${id} AND deleted_at IS NULL`);
    if (rows[0] === undefined) {
      return yield* new AssessmentError({ reason: "not-found" });
    }
    return rows[0];
  });

  const create = Effect.fn("AssessmentService.create")(function* (input: AssessmentCreateInput) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const id = AssessmentId.make(yield* random.uuidV4());
    return yield* withStorageErrors(
      sql.withTransaction(
        Effect.gen(function* () {
          const projects = yield* sql`SELECT project_id FROM projection_projects
            WHERE project_id = ${input.projectId} AND deleted_at IS NULL`;
          if (projects.length === 0) {
            return yield* new AssessmentError({ reason: "not-found" });
          }
          yield* sql`INSERT INTO assessments (
            id, project_id, title, description, goal, status, paused, coverage_enabled,
            planner_round, worker_slots, created_at, updated_at
          ) VALUES (
            ${id}, ${input.projectId}, ${input.title}, ${input.description ?? ""}, ${input.goal},
            'created', 0, 1, 0, ${input.workerSlots ?? 3}, ${now}, ${now}
          )`;
          if (input.goal.trim().length > 0) {
            yield* sql`INSERT INTO assessment_nodes
              (id, assessment_id, kind, state, payload_json, priority, created_at, updated_at)
              VALUES (${yield* random.uuidV4()}, ${id}, 'goal', 'active',
                ${jsonText({ text: input.goal })}, 10, ${now}, ${now})`;
          }
          const rows = yield* sql<AssessmentRow>`SELECT * FROM assessments WHERE id = ${id}`;
          return yield* toAssessment(rows[0]!);
        }),
      ),
    );
  });

  const list = Effect.fn("AssessmentService.list")(function* (input: AssessmentListInput) {
    const limit = input.limit ?? 50;
    const offset = input.offset ?? 0;
    const status = input.status ?? null;
    const where = status === null ? "deleted_at IS NULL" : "deleted_at IS NULL AND status = ?";
    const params = status === null ? [] : [status];
    const totalRows = yield* withStorageErrors(
      sql.unsafe<{ readonly total: number }>(
        `SELECT COUNT(*) AS total FROM assessments WHERE ${where}`,
        [...params, input.projectId] as ReadonlyArray<unknown>,
      ),
    );
    const rows = yield* withStorageErrors(
      sql.unsafe<AssessmentRow>(
        `SELECT * FROM assessments WHERE ${where} AND project_id = ? ORDER BY created_at DESC, id LIMIT ? OFFSET ?`,
        [...params, input.projectId, limit, offset] as ReadonlyArray<unknown>,
      ),
    );
    const assessments = yield* Effect.forEach(rows, toAssessment);
    return { assessments, total: totalRows[0]?.total ?? 0 };
  }, NodeSqliteClient.readOnly);

  const get = Effect.fn("AssessmentService.get")(function* (id: AssessmentId) {
    return yield* toAssessment(yield* requireAssessment(id));
  }, NodeSqliteClient.readOnly);

  const control = Effect.fn("AssessmentService.control")(function* (input: AssessmentControlInput) {
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* requireAssessment(input.id);
    switch (input.action) {
      case "pause":
        yield* withStorageErrors(sql`UPDATE assessments SET status = 'paused', paused = 1,
          updated_at = ${now} WHERE id = ${input.id}`);
        break;
      case "resume":
        yield* withStorageErrors(sql`UPDATE assessments SET status = 'running', paused = 0,
          updated_at = ${now} WHERE id = ${input.id}`);
        break;
      case "stop":
        yield* withStorageErrors(sql`UPDATE assessments SET status = 'stopped', paused = 0,
          completed_at = ${now}, updated_at = ${now} WHERE id = ${input.id}`);
        break;
    }
    return yield* toAssessment(yield* requireAssessment(input.id));
  });

  const listTargets = Effect.fn("AssessmentService.listTargets")(function* (id: AssessmentId) {
    yield* requireAssessment(id);
    const rows = yield* withStorageErrors(sql<TargetRow>`SELECT * FROM assessment_targets
      WHERE assessment_id = ${id} ORDER BY created_at, id`);
    return yield* Effect.forEach(rows, (row) =>
      decodeTarget({
        id: row.id,
        assessmentId: row.assessment_id,
        kind: row.kind,
        value: row.value,
        assetId: row.asset_id,
        source: row.source,
        reason: row.reason,
        createdAt: row.created_at,
      }).pipe(Effect.mapError(storageError)),
    );
  }, NodeSqliteClient.readOnly);

  const addTargets = Effect.fn("AssessmentService.addTargets")(function* (
    input: AssessmentTargetAddInput,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* requireAssessment(input.assessmentId);
    return yield* withStorageErrors(
      sql.withTransaction(
        Effect.gen(function* () {
          for (const entry of input.entries) {
            yield* sql`INSERT INTO assessment_targets
              (id, assessment_id, kind, value, asset_id, source, reason, created_at)
              VALUES (${yield* random.uuidV4()}, ${input.assessmentId}, ${entry.kind},
                ${entry.value}, NULL, 'agent', ${entry.reason ?? ""}, ${now})
              ON CONFLICT(assessment_id, kind, value) DO NOTHING`;
          }
          const rows = yield* sql<TargetRow>`SELECT * FROM assessment_targets
            WHERE assessment_id = ${input.assessmentId} ORDER BY created_at, id`;
          return yield* Effect.forEach(rows, (row) =>
            decodeTarget({
              id: row.id,
              assessmentId: row.assessment_id,
              kind: row.kind,
              value: row.value,
              assetId: row.asset_id,
              source: row.source,
              reason: row.reason,
              createdAt: row.created_at,
            }).pipe(Effect.mapError(storageError)),
          );
        }),
      ),
    );
  });

  const insertNode = Effect.fn("AssessmentService.insertNode")(function* (input: {
    assessmentId: AssessmentId;
    kind: AssessmentNodeKind;
    state: string;
    payload: Record<string, unknown>;
    priority: number;
  }) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const id = yield* random.uuidV4();
    yield* sql`INSERT INTO assessment_nodes
      (id, assessment_id, kind, state, payload_json, priority, created_at, updated_at)
      VALUES (${id}, ${input.assessmentId}, ${input.kind}, ${input.state},
        ${jsonText(input.payload)}, ${input.priority}, ${now}, ${now})`;
    return id;
  });

  const summaries = Effect.fn("AssessmentService.summaries")(function* (
    assessmentId: AssessmentId,
    kind: AssessmentNodeKind,
    state?: string,
  ) {
    const rows =
      state === undefined
        ? yield* withStorageErrors(
            sql<NodeRow>`SELECT id, kind, state, payload_json, priority FROM assessment_nodes
              WHERE assessment_id = ${assessmentId} AND kind = ${kind}
              ORDER BY priority DESC, created_at DESC, id LIMIT 50`,
          )
        : yield* withStorageErrors(
            sql<NodeRow>`SELECT id, kind, state, payload_json, priority FROM assessment_nodes
              WHERE assessment_id = ${assessmentId} AND kind = ${kind} AND state = ${state}
              ORDER BY priority DESC, created_at DESC, id LIMIT 50`,
          );
    return yield* decodeSummaries(rows.map(summarizeNode)).pipe(Effect.mapError(storageError));
  });

  const overview = Effect.fn("AssessmentService.overview")(function* (id: AssessmentId) {
    const assessment = yield* toAssessment(yield* requireAssessment(id));
    const goals = yield* summaries(id, "goal", "active");
    const openIntents = yield* summaries(id, "intent", "open");
    const runningIntents = yield* summaries(id, "intent", "running");
    const recentFacts = yield* summaries(id, "fact", "confirmed");
    const findings = yield* summaries(id, "finding");
    const countRows = yield* withStorageErrors(
      sql<{ readonly facts: number; readonly findings: number; readonly open_intents: number }>`
        SELECT
          COALESCE(SUM(CASE WHEN kind = 'fact' AND state = 'confirmed' THEN 1 ELSE 0 END), 0) AS facts,
          COALESCE(SUM(CASE WHEN kind = 'finding' THEN 1 ELSE 0 END), 0) AS findings,
          COALESCE(SUM(CASE WHEN kind = 'intent' AND state = 'open' THEN 1 ELSE 0 END), 0) AS open_intents
        FROM assessment_nodes WHERE assessment_id = ${id}`,
    );
    const counts = countRows[0] ?? { facts: 0, findings: 0, open_intents: 0 };
    return yield* decodeOverview({
      assessment,
      goals,
      openIntents,
      runningIntents,
      recentFacts,
      findings,
      counts: {
        facts: counts.facts ?? 0,
        findings: counts.findings ?? 0,
        openIntents: counts.open_intents ?? 0,
      },
    }).pipe(Effect.mapError(storageError));
  }, NodeSqliteClient.readOnly);

  const addGoals = Effect.fn("AssessmentService.addGoals")(function* (input: AssessmentGoalInput) {
    yield* requireAssessment(input.assessmentId);
    return yield* withStorageErrors(
      Effect.gen(function* () {
        const created: AssessmentNodeSummary[] = [];
        for (const goal of input.goals) {
          const id = yield* insertNode({
            assessmentId: input.assessmentId,
            kind: "goal",
            state: "active",
            payload: { text: goal.text, vulnClass: goal.vulnClass },
            priority: 10,
          });
          created.push({
            id,
            kind: "goal",
            state: "active",
            summary: goal.text,
            priority: 10,
            assetIds: [],
          });
        }
        return created;
      }),
    );
  });

  const addIntents = Effect.fn("AssessmentService.addIntents")(function* (
    input: AssessmentIntentInput,
  ) {
    yield* requireAssessment(input.assessmentId);
    return yield* withStorageErrors(
      Effect.gen(function* () {
        const created: AssessmentNodeSummary[] = [];
        for (const summary of input.summaries) {
          const assetIds = input.assetIds ?? [];
          const id = yield* insertNode({
            assessmentId: input.assessmentId,
            kind: "intent",
            state: "open",
            payload: {
              summary,
              assetIds: [...assetIds],
              parentIds: [...(input.parentIds ?? [])],
            },
            priority: input.priority ?? 5,
          });
          for (const parentId of input.parentIds ?? []) {
            yield* sql`INSERT INTO assessment_edges (assessment_id, src_id, rel, dst_id)
              VALUES (${input.assessmentId}, ${parentId}, 'derived_from', ${id})
              ON CONFLICT DO NOTHING`;
          }
          for (const assetId of assetIds) {
            yield* sql`INSERT INTO assessment_anchors (node_id, asset_id)
              VALUES (${id}, ${assetId}) ON CONFLICT DO NOTHING`;
          }
          created.push({
            id,
            kind: "intent",
            state: "open",
            summary,
            priority: input.priority ?? 5,
            assetIds,
          });
        }
        return created;
      }),
    );
  });

  const recordFact = Effect.fn("AssessmentService.recordFact")(function* (
    input: AssessmentFactInput,
  ) {
    yield* requireAssessment(input.assessmentId);
    return yield* withStorageErrors(
      Effect.gen(function* () {
        const assetIds = input.assetIds ?? [];
        const id = yield* insertNode({
          assessmentId: input.assessmentId,
          kind: "fact",
          state: "confirmed",
          payload: {
            summary: input.summary,
            detail: input.detail ?? "",
            evidence: input.evidence ?? "",
            confidence: input.confidence ?? "observed",
            assetIds: [...assetIds],
            intentId: input.intentId,
          },
          priority: 5,
        });
        if (input.intentId !== undefined) {
          yield* sql`INSERT INTO assessment_edges (assessment_id, src_id, rel, dst_id)
            VALUES (${input.assessmentId}, ${input.intentId}, 'derived_from', ${id})
            ON CONFLICT DO NOTHING`;
        }
        for (const assetId of assetIds) {
          yield* sql`INSERT INTO assessment_anchors (node_id, asset_id)
            VALUES (${id}, ${assetId}) ON CONFLICT DO NOTHING`;
        }
        return {
          id,
          kind: "fact" as const,
          state: "confirmed",
          summary: input.summary,
          priority: 5,
          assetIds,
        };
      }),
    );
  });

  return AssessmentService.of({
    create,
    list,
    get,
    control,
    addTargets,
    listTargets,
    overview,
    addGoals,
    addIntents,
    recordFact,
  });
});

export const layer = Layer.effect(AssessmentService, make);
