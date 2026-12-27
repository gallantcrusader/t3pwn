import {
  Assessment,
  AssessmentControlInput,
  AssessmentCoverage,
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
  AssessmentTrafficCaptureInput,
  type AssessmentEngineState,
  type AssessmentNodeKind,
  type AssessmentStatus,
} from "@t3tools/contracts/assessment";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { TargetAssetId } from "@t3tools/contracts/targetAsset";
import { type AssessmentPromptKind } from "@t3tools/contracts/assessmentOperations";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Option from "effect/Option";
import * as ScopeService from "../security/ScopeService.ts";
import type { AssessmentPromptAdditions } from "./AssessmentPromptService.ts";

export class AssessmentService extends Context.Service<
  AssessmentService,
  {
    readonly create: (input: AssessmentCreateInput) => Effect.Effect<Assessment, AssessmentError>;
    readonly list: (
      input: AssessmentListInput,
    ) => Effect.Effect<AssessmentListResult, AssessmentError>;
    readonly get: (id: AssessmentId) => Effect.Effect<Assessment, AssessmentError>;
    readonly control: (input: AssessmentControlInput) => Effect.Effect<Assessment, AssessmentError>;
    readonly setTrafficCapture: (
      input: AssessmentTrafficCaptureInput,
    ) => Effect.Effect<Assessment, AssessmentError>;
    readonly addTargets: (
      input: AssessmentTargetAddInput,
    ) => Effect.Effect<AssessmentTarget[], AssessmentError>;
    readonly listTargets: (id: AssessmentId) => Effect.Effect<AssessmentTarget[], AssessmentError>;
    /** What the operator and the digest add to the engine's next prompt of this kind. */
    readonly promptAdditions: (
      id: AssessmentId,
      kind: AssessmentPromptKind,
    ) => Effect.Effect<AssessmentPromptAdditions, AssessmentError>;
    readonly overview: (id: AssessmentId) => Effect.Effect<AssessmentOverview, AssessmentError>;
    readonly coverage: (id: AssessmentId) => Effect.Effect<AssessmentCoverage, AssessmentError>;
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
export const encodeModelSelectionJson = Schema.encodeEffect(Schema.fromJsonString(ModelSelection));
export const decodeModelSelectionJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ModelSelection),
);
const decodeTarget = Schema.decodeUnknownEffect(AssessmentTarget);
const decodeSummaries = Schema.decodeUnknownEffect(Schema.Array(AssessmentNodeSummary));
const decodeOverview = Schema.decodeUnknownEffect(AssessmentOverview);
const decodeCoverage = Schema.decodeUnknownEffect(AssessmentCoverage);

interface AssessmentRow {
  readonly id: string;
  readonly project_id: string;
  readonly title: string;
  readonly description: string;
  readonly goal: string;
  readonly status: AssessmentStatus;
  readonly paused: number;
  readonly coverage_enabled: number;
  readonly traffic_capture_enabled: number;
  readonly planner_round: number;
  readonly worker_slots: number;
  readonly deadline_at: string | null;
  readonly planner_model_json: string | null;
  readonly worker_model_json: string | null;
  readonly engine_status: AssessmentEngineState;
  readonly heartbeat_at: string | null;
  readonly category: string;
  readonly tags_json: string;
  readonly planner_fallback_json: string;
  readonly worker_fallback_json: string;
  readonly archived_at: string | null;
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
    trafficCaptureEnabled: row.traffic_capture_enabled === 1,
    plannerRound: row.planner_round,
    workerSlots: row.worker_slots,
    deadlineAt: row.deadline_at,
    plannerModelSelection: parseJson(row.planner_model_json ?? "null", null),
    workerModelSelection: parseJson(row.worker_model_json ?? "null", null),
    engineStatus: row.engine_status,
    heartbeatAt: row.heartbeat_at,
    category: row.category,
    tags: parseJson(row.tags_json, []),
    plannerFallbackModels: parseJson(row.planner_fallback_json, []),
    workerFallbackModels: parseJson(row.worker_fallback_json, []),
    archivedAt: row.archived_at,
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
    const modelJson =
      input.modelSelection === undefined
        ? null
        : yield* withStorageErrors(encodeModelSelectionJson(input.modelSelection));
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
            planner_round, worker_slots, planner_model_json, worker_model_json, deadline_at,
            created_at, updated_at
          ) VALUES (
            ${id}, ${input.projectId}, ${input.title}, ${input.description ?? ""}, ${input.goal},
            'created', 0, 1, 0, ${input.workerSlots ?? 3}, ${modelJson}, ${modelJson},
            ${input.deadlineAt ?? null}, ${now}, ${now}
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
    const where = [
      "deleted_at IS NULL",
      ...(status === null ? [] : ["status = ?"]),
      ...(input.archived === undefined
        ? []
        : [`archived_at IS ${input.archived ? "NOT NULL" : "NULL"}`]),
    ].join(" AND ");
    const params = status === null ? [] : [status];
    const totalRows = yield* withStorageErrors(
      sql.unsafe<{ readonly total: number }>(
        `SELECT COUNT(*) AS total FROM assessments WHERE ${where} AND project_id = ?`,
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

  const promptAdditions = Effect.fn("AssessmentService.promptAdditions")(function* (
    id: AssessmentId,
    kind: AssessmentPromptKind,
  ) {
    const overrides = yield* withStorageErrors(
      sql<{ readonly version: number; readonly override_text: string }>`
        SELECT version, override_text FROM assessment_prompt_versions
        WHERE assessment_id = ${id} AND kind = ${kind} ORDER BY version DESC LIMIT 1`,
    );
    const digests =
      kind === "worker"
        ? []
        : yield* withStorageErrors(sql<{ readonly payload_json: string }>`
            SELECT payload_json FROM assessment_nodes
            WHERE assessment_id = ${id} AND kind = 'digest' AND state = 'active'
            ORDER BY updated_at DESC, id LIMIT 1`);
    const digest =
      digests[0] === undefined
        ? undefined
        : parseJson<Record<string, unknown>>(digests[0].payload_json, {}).summary;
    return {
      override:
        overrides[0] === undefined
          ? null
          : { text: overrides[0].override_text, version: overrides[0].version },
      digest: typeof digest === "string" ? digest : null,
    };
  }, NodeSqliteClient.readOnly);

  const setTrafficCapture = Effect.fn("AssessmentService.setTrafficCapture")(function* (
    input: AssessmentTrafficCaptureInput,
  ) {
    return yield* Effect.gen(function* () {
      yield* requireAssessment(input.id);
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`UPDATE assessments
        SET traffic_capture_enabled = ${input.enabled ? 1 : 0}, updated_at = ${now}
        WHERE id = ${input.id}`;
      const rows = yield* sql<AssessmentRow>`SELECT * FROM assessments WHERE id = ${input.id}`;
      return yield* toAssessment(rows[0]!);
    }).pipe(withStorageErrors);
  });

  const addTargets = Effect.fn("AssessmentService.addTargets")(function* (
    input: AssessmentTargetAddInput,
  ) {
    const assessment = yield* requireAssessment(input.assessmentId);
    const scope = yield* Effect.serviceOption(ScopeService.ScopeService);
    const now = DateTime.formatIso(yield* DateTime.now);
    return yield* withStorageErrors(
      sql.withTransaction(
        Effect.gen(function* () {
          for (const entry of input.entries) {
            if (Option.isSome(scope)) {
              const verdict = yield* scope.value
                .check(ProjectId.make(assessment.project_id), entry.value)
                .pipe(
                  Effect.mapError((cause) => new AssessmentError({ reason: "storage", cause })),
                );
              if (!verdict.allowed) {
                return yield* new AssessmentError({
                  reason: "out-of-scope",
                  target: entry.value,
                });
              }
            }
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
    const hintRows = yield* withStorageErrors(
      sql<NodeRow>`SELECT id, kind, state, payload_json, priority FROM assessment_nodes
        WHERE assessment_id = ${id} AND kind = 'hint' AND state = 'active'
        ORDER BY created_at DESC, id LIMIT 20`,
    );
    const doneRows = yield* withStorageErrors(
      sql<NodeRow>`SELECT id, kind, state, payload_json, priority FROM assessment_nodes
        WHERE assessment_id = ${id} AND kind = 'intent' AND state IN ('done', 'blocked', 'cancelled')
        ORDER BY updated_at DESC, id LIMIT 12`,
    );
    const countRows = yield* withStorageErrors(
      sql<{
        readonly facts: number;
        readonly findings: number;
        readonly done_intents: number;
        readonly open_intents: number;
      }>`
        SELECT
          COALESCE(SUM(CASE WHEN kind = 'fact' AND state = 'confirmed' THEN 1 ELSE 0 END), 0) AS facts,
          COALESCE(SUM(CASE WHEN kind = 'finding' THEN 1 ELSE 0 END), 0) AS findings,
          COALESCE(SUM(CASE WHEN kind = 'intent' AND state = 'done' THEN 1 ELSE 0 END), 0) AS done_intents,
          COALESCE(SUM(CASE WHEN kind = 'intent' AND state = 'open' THEN 1 ELSE 0 END), 0) AS open_intents
        FROM assessment_nodes WHERE assessment_id = ${id}`,
    );
    const counts = countRows[0] ?? { facts: 0, findings: 0, done_intents: 0, open_intents: 0 };
    return yield* decodeOverview({
      assessment,
      goals,
      hints: hintRows.map(summarizeNode),
      openIntents,
      runningIntents,
      recentDoneIntents: doneRows.map(summarizeNode),
      recentFacts,
      findings,
      counts: {
        facts: counts.facts ?? 0,
        findings: counts.findings ?? 0,
        doneIntents: counts.done_intents ?? 0,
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

  const coverage = Effect.fn("AssessmentService.coverage")(function* (id: AssessmentId) {
    yield* requireAssessment(id);
    const targets = yield* withStorageErrors(
      sql<TargetRow>`SELECT * FROM assessment_targets WHERE assessment_id = ${id} ORDER BY created_at, id`,
    );
    const assetRows = yield* withStorageErrors(
      sql<{ readonly asset_id: string; readonly finding_count: number }>`
        SELECT aa.asset_id,
          (SELECT COUNT(DISTINCT fa.finding_id) FROM finding_assets fa WHERE fa.asset_id = aa.asset_id) AS finding_count
        FROM assessment_assets aa WHERE aa.assessment_id = ${id}`,
    );
    const findingRows = yield* withStorageErrors(
      sql<{ readonly finding_id: string }>`
        SELECT DISTINCT fa.finding_id
        FROM finding_assets fa
        JOIN assessment_assets aa ON aa.asset_id = fa.asset_id
        WHERE aa.assessment_id = ${id}`,
    );
    const factRows = yield* withStorageErrors(
      sql<{ readonly asset_id: string; readonly fact_count: number }>`
        SELECT json_each.value AS asset_id, COUNT(*) AS fact_count
        FROM assessment_nodes, json_each(json_extract(assessment_nodes.payload_json, '$.assetIds'))
        WHERE assessment_nodes.assessment_id = ${id} AND assessment_nodes.kind = 'fact'
        GROUP BY json_each.value`,
    );
    const assets = new Map<string, { readonly findings: number }>();
    for (const row of assetRows) assets.set(row.asset_id, { findings: row.finding_count });
    const facts = new Map<string, number>();
    for (const row of factRows) facts.set(row.asset_id, row.fact_count);
    const entries = targets.map((target) => {
      const asset = target.asset_id === null ? undefined : assets.get(target.asset_id);
      return {
        id: target.id,
        kind: target.kind,
        value: target.value,
        assetId: target.asset_id,
        assetCount: asset === undefined ? 0 : 1,
        factCount: target.asset_id === null ? 0 : (facts.get(target.asset_id) ?? 0),
        findingCount: asset?.findings ?? 0,
        covered: asset !== undefined,
      };
    });
    const covered = entries.filter((entry) => entry.covered).length;
    return yield* decodeCoverage({
      assessmentId: id,
      entries,
      counts: {
        targets: entries.length,
        covered,
        uncovered: entries.length - covered,
        assets: assets.size,
        facts: facts.size === 0 ? 0 : [...facts.values()].reduce((sum, value) => sum + value, 0),
        findings: findingRows.length,
      },
    }).pipe(Effect.mapError(storageError));
  }, NodeSqliteClient.readOnly);

  return AssessmentService.of({
    create,
    list,
    get,
    control,
    setTrafficCapture,
    addTargets,
    listTargets,
    promptAdditions,
    overview,
    coverage,
    addGoals,
    addIntents,
    recordFact,
  });
});

export const layer = Layer.effect(AssessmentService, make);
