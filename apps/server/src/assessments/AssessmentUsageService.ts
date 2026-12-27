import {
  AssessmentUsage,
  AssessmentUsageError,
  AssessmentUsageInput,
  type AssessmentUsageBucket,
  type AssessmentUsageRole,
} from "@t3tools/contracts/assessmentUsage";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

export class AssessmentUsageService extends Context.Service<
  AssessmentUsageService,
  {
    readonly get: (
      input: AssessmentUsageInput,
    ) => Effect.Effect<AssessmentUsage, AssessmentUsageError>;
  }
>()("t3/assessments/AssessmentUsageService") {}

const isUsageError = Schema.is(AssessmentUsageError);
const storageError = (cause: unknown) =>
  isUsageError(cause) ? cause : new AssessmentUsageError({ reason: "storage", cause });

const TurnPayload = Schema.Struct({
  model: Schema.optional(Schema.String),
  turnTokenUsage: Schema.optional(
    Schema.Struct({
      usageStatus: Schema.String,
      inputTokens: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
      outputTokens: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
      cachedInputTokens: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    }),
  ),
});
const decodeTurnPayload = Schema.decodeUnknownEffect(Schema.fromJsonString(TurnPayload));

type RoleRow = {
  readonly threadId: string;
  readonly role: AssessmentUsageRole;
  readonly model: string | null;
};

interface BucketState {
  key: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  reportedTurns: number;
  partialTurns: number;
  unreportedTurns: number;
}
const emptyBucket = (key: string): BucketState => ({
  key,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  reportedTurns: 0,
  partialTurns: 0,
  unreportedTurns: 0,
});

export const layer = Layer.effect(
  AssessmentUsageService,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const get: AssessmentUsageService["Service"]["get"] = Effect.fn("AssessmentUsageService.get")(
      function* (input) {
        const assessmentRows = yield* sql<{
          readonly plannerModel: string | null;
          readonly workerModel: string | null;
        }>`SELECT json_extract(planner_model_json, '$.model') AS "plannerModel",
              json_extract(worker_model_json, '$.model') AS "workerModel"
            FROM assessments WHERE id = ${input.assessmentId}`;
        const assessment = assessmentRows[0];
        if (assessment === undefined) {
          return yield* new AssessmentUsageError({ reason: "not-found" });
        }
        const roles = yield* sql<RoleRow>`
          SELECT planner_thread_id AS "threadId", 'planner' AS role, ${assessment.plannerModel} AS model
            FROM assessments WHERE id = ${input.assessmentId} AND planner_thread_id IS NOT NULL
          UNION
          SELECT control_thread_id AS "threadId", 'control' AS role, ${assessment.plannerModel} AS model
            FROM assessments WHERE id = ${input.assessmentId} AND control_thread_id IS NOT NULL
          UNION
          SELECT thread_id AS "threadId", 'worker' AS role, ${assessment.workerModel} AS model
            FROM assessment_runs WHERE assessment_id = ${input.assessmentId}
          UNION
          SELECT thread_id AS "threadId", 'worker' AS role, ${assessment.workerModel} AS model
            FROM assessment_workers WHERE assessment_id = ${input.assessmentId}`;
        if (roles.length === 0) {
          return {
            assessmentId: input.assessmentId,
            threadCount: 0,
            turnCount: 0,
            inputTokens: 0,
            outputTokens: 0,
            cachedInputTokens: 0,
            reportedTurns: 0,
            partialTurns: 0,
            unreportedTurns: 0,
            byRole: [],
            byModel: [],
          };
        }
        const roleById = new Map(roles.map((row) => [row.threadId, row]));
        const turns = yield* sql<{ readonly threadId: string; readonly payloadJson: string }>`
          SELECT pt.thread_id AS "threadId", pt.payload_json AS "payloadJson"
          FROM orchestration_v2_projection_provider_turns AS pt
          WHERE pt.thread_id IN ${sql.in(roles.map((row) => row.threadId))}
          ORDER BY pt.started_at, pt.ordinal`;
        let inputTokens = 0;
        let outputTokens = 0;
        let cachedInputTokens = 0;
        let reportedTurns = 0;
        let partialTurns = 0;
        let unreportedTurns = 0;
        const byRole = new Map<string, BucketState>();
        const byModel = new Map<string, BucketState>();
        for (const row of turns) {
          const role = roleById.get(row.threadId);
          if (role === undefined) continue;
          const payload = yield* decodeTurnPayload(row.payloadJson).pipe(
            Effect.orElseSucceed(() => ({ model: undefined, turnTokenUsage: undefined })),
          );
          const usage = payload.turnTokenUsage;
          const roleBucket = byRole.get(role.role) ?? emptyBucket(role.role);
          const modelKey = payload.model ?? role.model ?? "unknown";
          const modelBucket = byModel.get(modelKey) ?? emptyBucket(modelKey);
          byRole.set(role.role, roleBucket);
          byModel.set(modelKey, modelBucket);
          if (usage === undefined || usage.usageStatus === "unavailable") {
            unreportedTurns++;
            roleBucket.unreportedTurns++;
            modelBucket.unreportedTurns++;
            continue;
          }
          const input = usage.inputTokens ?? 0;
          const output = usage.outputTokens ?? 0;
          const cached = usage.cachedInputTokens ?? 0;
          inputTokens += input;
          outputTokens += output;
          cachedInputTokens += cached;
          roleBucket.inputTokens += input;
          roleBucket.outputTokens += output;
          roleBucket.cachedInputTokens += cached;
          modelBucket.inputTokens += input;
          modelBucket.outputTokens += output;
          modelBucket.cachedInputTokens += cached;
          if (usage.usageStatus === "partial") {
            partialTurns++;
            roleBucket.partialTurns++;
            modelBucket.partialTurns++;
          } else {
            reportedTurns++;
            roleBucket.reportedTurns++;
            modelBucket.reportedTurns++;
          }
        }
        return {
          assessmentId: input.assessmentId,
          threadCount: roles.length,
          turnCount: turns.length,
          inputTokens,
          outputTokens,
          cachedInputTokens,
          reportedTurns,
          partialTurns,
          unreportedTurns,
          byRole: [...byRole.values()].toSorted((a, b) =>
            a.key.localeCompare(b.key),
          ) satisfies AssessmentUsageBucket[],
          byModel: [...byModel.values()].toSorted(
            (a, b) =>
              b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens) ||
              a.key.localeCompare(b.key),
          ),
        };
      },
      NodeSqliteClient.readOnly,
      Effect.mapError(storageError),
    );
    return AssessmentUsageService.of({ get });
  }),
);
