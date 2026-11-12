import {
  Finding,
  FindingCreateInput,
  FindingError,
  FindingEvidence,
  FindingId,
  FindingSummary,
  type FindingKey,
  type FindingListInput,
  type FindingListResult,
  type FindingUpdateStatusInput,
  type ProjectId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

export class FindingsService extends Context.Service<
  FindingsService,
  {
    readonly create: (input: FindingCreateInput) => Effect.Effect<FindingSummary, FindingError>;
    readonly list: (input: FindingListInput) => Effect.Effect<FindingListResult, FindingError>;
    readonly get: (input: FindingKey) => Effect.Effect<Finding, FindingError>;
    readonly updateStatus: (
      input: FindingUpdateStatusInput,
    ) => Effect.Effect<FindingSummary, FindingError>;
    readonly delete: (input: FindingKey) => Effect.Effect<void, FindingError>;
  }
>()("t3/findings/FindingsService") {}

const isFindingError = Schema.is(FindingError);
const evidenceJson = Schema.fromJsonString(Schema.Array(FindingEvidence));
const decodeEvidence = Schema.decodeUnknownEffect(evidenceJson);
const encodeEvidence = Schema.encodeEffect(evidenceJson);
const decodeFinding = Schema.decodeUnknownEffect(Finding);
const decodeSummary = Schema.decodeUnknownEffect(FindingSummary);
const decodeSummaries = Schema.decodeUnknownEffect(Schema.Array(FindingSummary));
const decodeCreate = Schema.decodeEffect(FindingCreateInput);
const storageError = (cause: unknown) =>
  isFindingError(cause) ? cause : new FindingError({ reason: "storage", cause });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const summaryColumns = sql`id, project_id AS "projectId", thread_id AS "threadId", turn_id AS "turnId",
    severity, title, status, created_at AS "createdAt"`;

  const requireProject = Effect.fn("FindingsService.requireProject")(function* (id: ProjectId) {
    const rows =
      yield* sql`SELECT project_id FROM projection_projects WHERE project_id = ${id} AND deleted_at IS NULL`;
    if (rows.length === 0) return yield* new FindingError({ reason: "not-found" });
  });
  const get = Effect.fn("FindingsService.get")(
    function* (input: FindingKey) {
      yield* requireProject(input.projectId);
      const rows =
        yield* sql`SELECT ${summaryColumns}, description, evidence_json AS "evidence", suggested_fix AS "suggestedFix"
      FROM project_findings WHERE project_id = ${input.projectId} AND id = ${input.id}`;
      const row = rows[0];
      if (row === undefined) return yield* new FindingError({ reason: "not-found" });
      const evidence = yield* decodeEvidence(row.evidence);
      return yield* decodeFinding({ ...row, evidence });
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(storageError),
  );

  const create = Effect.fn("FindingsService.create")(
    function* (raw: FindingCreateInput) {
      const input = yield* decodeCreate(raw);
      yield* requireProject(input.projectId);
      if (input.turnId !== undefined && input.threadId === undefined)
        return yield* new FindingError({ reason: "invalid-reference" });
      if (input.threadId !== undefined) {
        const threads = yield* sql`SELECT thread_id FROM orchestration_v2_projection_threads
        WHERE thread_id = ${input.threadId} AND project_id = ${input.projectId} AND deleted_at IS NULL`;
        if (threads.length === 0) return yield* new FindingError({ reason: "invalid-reference" });
        if (input.turnId !== undefined) {
          const runs = yield* sql`SELECT run_id FROM orchestration_v2_projection_runs
          WHERE run_id = ${input.turnId} AND thread_id = ${input.threadId}`;
          if (runs.length === 0) return yield* new FindingError({ reason: "invalid-reference" });
        }
      }
      const id = FindingId.make(yield* random.uuidV4());
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      const evidence = yield* encodeEvidence(input.evidence);
      const rows = yield* sql`INSERT INTO project_findings
      (id, project_id, thread_id, turn_id, severity, title, status, created_at, description, evidence_json, suggested_fix)
      VALUES (${id}, ${input.projectId}, ${input.threadId ?? null}, ${input.turnId ?? null}, ${input.severity},
        ${input.title}, 'open', ${createdAt}, ${input.description}, ${evidence}, ${input.suggestedFix})
      RETURNING ${summaryColumns}`;
      return yield* decodeSummary(rows[0]);
    },
    sql.withTransaction,
    Effect.mapError(storageError),
  );

  const list = Effect.fn("FindingsService.list")(
    function* (input: FindingListInput) {
      yield* requireProject(input.projectId);
      const limit = Math.min(100, Math.max(1, input.limit ?? 100));
      const cursor = input.cursor ?? 0;
      const rows =
        yield* sql`SELECT ${summaryColumns} FROM project_findings WHERE project_id = ${input.projectId}
      ORDER BY CASE WHEN status IN ('open', 'confirmed') THEN 0 ELSE 1 END,
        CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,
        created_at DESC, id DESC LIMIT ${limit + 1} OFFSET ${cursor}`;
      return {
        findings: yield* decodeSummaries(rows.slice(0, limit)),
        nextCursor: rows.length > limit ? cursor + limit : null,
      };
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(storageError),
  );

  const updateStatus = Effect.fn("FindingsService.updateStatus")(function* (
    input: FindingUpdateStatusInput,
  ) {
    yield* requireProject(input.projectId);
    const rows = yield* sql`UPDATE project_findings SET status = ${input.status}
      WHERE project_id = ${input.projectId} AND id = ${input.id} RETURNING ${summaryColumns}`;
    if (rows.length === 0) return yield* new FindingError({ reason: "not-found" });
    return yield* decodeSummary(rows[0]);
  }, Effect.mapError(storageError));

  const remove = Effect.fn("FindingsService.delete")(function* (input: FindingKey) {
    yield* requireProject(input.projectId);
    const rows =
      yield* sql`DELETE FROM project_findings WHERE project_id = ${input.projectId} AND id = ${input.id} RETURNING id`;
    if (rows.length === 0) return yield* new FindingError({ reason: "not-found" });
  }, Effect.mapError(storageError));
  return FindingsService.of({ create, list, get, updateStatus, delete: remove });
});

export const layer = Layer.effect(FindingsService, make);
