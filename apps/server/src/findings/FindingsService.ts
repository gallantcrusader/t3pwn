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
  type FindingMergeInput,
  type FindingUpdateStatusInput,
  type FindingWorkflowRun,
} from "@t3tools/contracts/finding";
import { type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type SecurityWorkflowError } from "@t3tools/contracts/securityWorkflow";
import { findingTag, renderFindingInput } from "@t3tools/shared/securityWorkflows";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import type * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as SecurityWorkflows from "../securityWorkflows/SecurityWorkflowService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TrafficEvidence from "../traffic/TrafficEvidenceService.ts";
import * as NotificationEvents from "../notifications/NotificationEvents.ts";

export class FindingsService extends Context.Service<
  FindingsService,
  {
    /** With an `idempotencyKey` its thread already used, returns that finding and adds nothing. */
    readonly create: (input: FindingCreateInput) => Effect.Effect<FindingSummary, FindingError>;
    /** Leaves out reports merged into another finding. */
    readonly list: (input: FindingListInput) => Effect.Effect<FindingListResult, FindingError>;
    readonly get: (input: FindingKey) => Effect.Effect<Finding, FindingError>;
    readonly updateStatus: (
      input: FindingUpdateStatusInput,
    ) => Effect.Effect<FindingSummary, FindingError>;
    /** Reports merged into the deleted finding become findings of their own again. */
    readonly delete: (input: FindingKey) => Effect.Effect<void, FindingError>;
    /** Folds `duplicateIds` into `id`. Each keeps its row, so `unmerge` restores it unchanged. */
    readonly merge: (input: FindingMergeInput) => Effect.Effect<FindingSummary, FindingError>;
    readonly unmerge: (input: FindingKey) => Effect.Effect<FindingSummary, FindingError>;
    /**
     * Starts a security workflow for a finding. The thread is tagged with the finding, the finding
     * records the run, and an empty `finding` input is filled from the finding as it is now.
     */
    readonly startWorkflow: (
      input: SecurityWorkflows.StartInput & { readonly id: FindingId },
    ) => Effect.Effect<ThreadLaunch.ThreadLaunchResult, FindingError | SecurityWorkflowError>;
  }
>()("t3/findings/FindingsService") {}

const WORKFLOW_RUN_LIMIT = 20;
const COMMIT_LIMIT = 20;

const isFindingError = Schema.is(FindingError);
const evidenceJson = Schema.fromJsonString(Schema.Array(FindingEvidence));
const decodeEvidence = Schema.decodeUnknownEffect(evidenceJson);
const encodeEvidence = Schema.encodeEffect(evidenceJson);
const decodeFinding = Schema.decodeUnknownEffect(Finding);
const decodeSummary = Schema.decodeUnknownEffect(FindingSummary);
const parseAssetIds = (json: string): ReadonlyArray<string> => {
  try {
    return JSON.parse(json) as ReadonlyArray<string>;
  } catch {
    return [];
  }
};
const toSummary = (row: unknown): Effect.Effect<FindingSummary, FindingError> =>
  decodeSummary({
    ...(row as object),
    assetIds: parseAssetIds((row as { assetIdsJson: string }).assetIdsJson),
  }).pipe(Effect.mapError(storageError));
const decodeCreate = Schema.decodeEffect(FindingCreateInput);
const storageError = (cause: unknown) =>
  isFindingError(cause) ? cause : new FindingError({ reason: "storage", cause });

interface WorkflowRunRow {
  readonly threadId: ThreadId;
  readonly templateId: string;
  readonly startedAt: string;
  readonly baseCommit: string | null;
  readonly liveThreadId: string | null;
  readonly threadTitle: string | null;
  readonly worktreePath: string | null;
  readonly runStatus: string | null;
  readonly runCompletedAt: string | null;
}

const workflowRunStatus = (row: WorkflowRunRow): FindingWorkflowRun["status"] => {
  if (row.liveThreadId === null) return "unavailable";
  switch (row.runStatus) {
    case null:
      return "idle";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "interrupted":
    case "cancelled":
    case "rolled_back":
      return "stopped";
    default:
      return "working";
  }
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const workflows = yield* SecurityWorkflows.SecurityWorkflowService;
  const trafficEvidence = yield* TrafficEvidence.TrafficEvidenceService;
  const events = yield* NotificationEvents.NotificationEvents;
  const summaryColumns = sql`id, project_id AS "projectId", thread_id AS "threadId", turn_id AS "turnId",
    severity, title, status, created_at AS "createdAt", merged_into AS "mergedInto",
    COALESCE((SELECT json_group_array(asset_id) FROM finding_assets
      WHERE finding_assets.finding_id = project_findings.id), '[]') AS "assetIdsJson",
    (SELECT COUNT(*) FROM project_findings AS merged
      WHERE merged.merged_into = project_findings.id) AS "duplicateCount"`;

  const requireProject = Effect.fn("FindingsService.requireProject")(function* (id: ProjectId) {
    const rows = yield* sql<{ readonly workspaceRoot: string }>`
      SELECT workspace_root AS "workspaceRoot" FROM projection_projects
      WHERE project_id = ${id} AND deleted_at IS NULL`;
    const row = rows[0];
    if (row === undefined) return yield* new FindingError({ reason: "not-found" });
    return row;
  });
  const readSummary = Effect.fn("FindingsService.readSummary")(function* (input: FindingKey) {
    const rows = yield* sql`SELECT ${summaryColumns} FROM project_findings
      WHERE project_id = ${input.projectId} AND id = ${input.id}`;
    if (rows[0] === undefined) return yield* new FindingError({ reason: "not-found" });
    return yield* toSummary(rows[0]);
  });

  const read = Effect.fn("FindingsService.read")(function* (input: FindingKey) {
    const project = yield* requireProject(input.projectId);
    const rows =
      yield* sql`SELECT ${summaryColumns}, description, evidence_json AS "evidence", suggested_fix AS "suggestedFix"
      FROM project_findings WHERE project_id = ${input.projectId} AND id = ${input.id}`;
    const row = rows[0];
    if (row === undefined) return yield* new FindingError({ reason: "not-found" });
    const duplicateRows = yield* sql<{ readonly evidence: string }>`
      SELECT duplicate.id, duplicate.thread_id AS "threadId", duplicate.turn_id AS "turnId",
        thread.title AS "threadTitle", duplicate.severity, duplicate.title,
        duplicate.created_at AS "createdAt", duplicate.evidence_json AS "evidence"
      FROM project_findings AS duplicate
      LEFT JOIN orchestration_v2_projection_threads AS thread
        ON thread.thread_id = duplicate.thread_id AND thread.deleted_at IS NULL
      WHERE duplicate.merged_into = ${input.id}
      ORDER BY duplicate.created_at, duplicate.id`;
    const duplicates = yield* Effect.forEach(duplicateRows, (duplicate) =>
      Effect.map(decodeEvidence(duplicate.evidence), (evidence) => ({ ...duplicate, evidence })),
    );
    const runs = yield* sql<WorkflowRunRow>`
      SELECT run.thread_id AS "threadId", run.template_id AS "templateId",
        run.started_at AS "startedAt", run.base_commit AS "baseCommit",
        thread.thread_id AS "liveThreadId", thread.title AS "threadTitle",
        json_extract(thread.payload_json, '$.worktreePath') AS "worktreePath",
        latest.status AS "runStatus", latest.completed_at AS "runCompletedAt"
      FROM finding_workflow_runs AS run
      LEFT JOIN orchestration_v2_projection_threads AS thread
        ON thread.thread_id = run.thread_id AND thread.deleted_at IS NULL
      LEFT JOIN orchestration_v2_projection_runs AS latest
        ON latest.thread_id = thread.thread_id AND latest.ordinal = (
          SELECT MAX(ordinal) FROM orchestration_v2_projection_runs
          WHERE thread_id = thread.thread_id)
      WHERE run.finding_id = ${input.id} OR run.finding_id IN (
        SELECT id FROM project_findings WHERE merged_into = ${input.id})
      ORDER BY run.started_at DESC, run.thread_id
      LIMIT ${WORKFLOW_RUN_LIMIT}`;
    return {
      finding: { ...row, evidence: yield* decodeEvidence(row.evidence), duplicates },
      runs,
      workspaceRoot: project.workspaceRoot,
    };
  }, NodeSqliteClient.readOnly);

  // Unreadable history (not a repository, a rewritten or unfetched base) reads as no commits.
  const commitsSince = Effect.fn("FindingsService.commitsSince")(
    function* (cwd: string, baseCommit: string, until: string | null) {
      const result = yield* git.execute({
        operation: "FindingsService.commitsSince",
        cwd,
        args: [
          "log",
          "--format=%H%x1f%s",
          `--max-count=${COMMIT_LIMIT}`,
          ...(until === null ? [] : [`--until=${until}`]),
          `${baseCommit}..HEAD`,
        ],
        allowNonZeroExit: true,
        timeoutMs: 5_000,
      });
      if (result.exitCode !== 0) return [];
      return result.stdout
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => {
          const [sha = "", subject = ""] = line.split("\u001f");
          return { sha, subject };
        });
    },
    Effect.catchTags({ GitCommandError: () => Effect.succeed([]) }),
  );

  const get = Effect.fn("FindingsService.get")(function* (input: FindingKey) {
    const { finding, runs, workspaceRoot } = yield* read(input);
    const workflowRuns = yield* Effect.forEach(
      runs,
      Effect.fnUntraced(function* (run) {
        const status = workflowRunStatus(run);
        // A shared project checkout also receives other work, so its commits stop counting
        // once the thread's latest run ended. A thread's own worktree has no such neighbours.
        const until = run.worktreePath === null && status !== "working" ? run.runCompletedAt : null;
        return {
          threadId: run.threadId,
          templateId: run.templateId,
          startedAt: run.startedAt,
          threadTitle: run.liveThreadId === null ? null : run.threadTitle,
          status,
          commits:
            run.liveThreadId === null || run.baseCommit === null
              ? []
              : yield* commitsSince(run.worktreePath ?? workspaceRoot, run.baseCommit, until),
        };
      }),
      { concurrency: 4 },
    );
    const assetRows = yield* sql<{ readonly assetId: string }>`
      SELECT asset_id AS "assetId" FROM finding_assets WHERE finding_id = ${input.id}
      ORDER BY asset_id`;
    const trafficBindings = yield* trafficEvidence.listForFinding({
      projectId: input.projectId,
      id: input.id,
    });
    return yield* decodeFinding({
      ...finding,
      assetIds: assetRows.map((row) => row.assetId),
      workflowRuns,
      trafficBindings,
    });
  }, Effect.mapError(storageError));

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
      const assetIds = [...new Set(input.assetIds ?? [])];
      if (assetIds.length > 0) {
        const linked = yield* sql<{ readonly assetId: string }>`
          SELECT asset_id AS "assetId" FROM project_asset_links
          WHERE project_id = ${input.projectId} AND asset_id IN ${sql.in(assetIds)}`;
        if (linked.length !== assetIds.length)
          return yield* new FindingError({ reason: "invalid-reference" });
      }
      if (input.idempotencyKey !== undefined) {
        const existing = yield* sql<{ readonly id: FindingId }>`SELECT id FROM project_findings
          WHERE project_id = ${input.projectId} AND COALESCE(thread_id, '') = ${input.threadId ?? ""}
            AND idempotency_key = ${input.idempotencyKey}`;
        if (existing[0] !== undefined)
          return yield* readSummary({ projectId: input.projectId, id: existing[0].id });
      }
      const id = FindingId.make(yield* random.uuidV4());
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      const evidence = yield* encodeEvidence(input.evidence);
      yield* sql`INSERT INTO project_findings
      (id, project_id, thread_id, turn_id, severity, title, status, created_at, description, evidence_json,
        suggested_fix, idempotency_key)
      VALUES (${id}, ${input.projectId}, ${input.threadId ?? null}, ${input.turnId ?? null}, ${input.severity},
        ${input.title}, 'open', ${createdAt}, ${input.description}, ${evidence}, ${input.suggestedFix},
        ${input.idempotencyKey ?? null})`;
      for (const assetId of assetIds) {
        yield* sql`INSERT INTO finding_assets (finding_id, asset_id)
          VALUES (${id}, ${assetId}) ON CONFLICT DO NOTHING`;
      }
      if (input.trafficRefs !== undefined && input.trafficRefs.length > 0) {
        yield* trafficEvidence.bindRefs(input.projectId, id, input.trafficRefs);
      }
      const summary = yield* readSummary({ projectId: input.projectId, id });
      yield* events.recordFindingCreated(summary);
      return summary;
    },
    sql.withTransaction,
    Effect.mapError(storageError),
  );

  const list = Effect.fn("FindingsService.list")(
    function* (input: FindingListInput) {
      yield* requireProject(input.projectId);
      const limit = Math.min(100, Math.max(1, input.limit ?? 100));
      const cursor = input.cursor ?? 0;
      const severity = input.severity ?? null;
      const status = input.status ?? null;
      const assetId = input.assetId ?? null;
      const rows = yield* sql`SELECT ${summaryColumns} FROM project_findings
      WHERE project_id = ${input.projectId} AND merged_into IS NULL
        AND (${severity} IS NULL OR severity = ${severity})
        AND (${status} IS NULL OR status = ${status})
        AND (${assetId} IS NULL OR EXISTS (
          SELECT 1 FROM finding_assets WHERE finding_id = project_findings.id AND asset_id = ${assetId}
        ))
      ORDER BY CASE WHEN status IN ('open', 'confirmed') THEN 0 ELSE 1 END,
        CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,
        created_at DESC, id DESC LIMIT ${limit + 1} OFFSET ${cursor}`;
      return {
        findings: yield* Effect.forEach(rows.slice(0, limit), toSummary),
        nextCursor: rows.length > limit ? cursor + limit : null,
      };
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(storageError),
  );

  const updateStatus = Effect.fn("FindingsService.updateStatus")(
    function* (input: FindingUpdateStatusInput) {
      yield* requireProject(input.projectId);
      const before = yield* readSummary(input);
      yield* sql`UPDATE project_findings SET status = ${input.status}
      WHERE project_id = ${input.projectId} AND id = ${input.id}`;
      const after = yield* readSummary(input);
      if (before.status !== after.status)
        yield* events.recordFindingStatusChanged(after, { from: before.status });
      return after;
    },
    sql.withTransaction,
    Effect.mapError(storageError),
  );

  const merge = Effect.fn("FindingsService.merge")(
    function* (input: FindingMergeInput) {
      yield* requireProject(input.projectId);
      const duplicateIds = [...new Set(input.duplicateIds)];
      if (duplicateIds.includes(input.id))
        return yield* new FindingError({ reason: "invalid-merge" });
      const rows = yield* sql<{ readonly id: FindingId; readonly mergedInto: FindingId | null }>`
        SELECT id, merged_into AS "mergedInto" FROM project_findings
        WHERE project_id = ${input.projectId} AND id IN ${sql.in([input.id, ...duplicateIds])}`;
      if (rows.length !== duplicateIds.length + 1)
        return yield* new FindingError({ reason: "not-found" });
      if (rows.some((row) => row.id === input.id && row.mergedInto !== null))
        return yield* new FindingError({ reason: "invalid-merge" });
      // Reports already merged into a duplicate follow it, so a primary is never itself merged.
      yield* sql`UPDATE project_findings SET merged_into = ${input.id}
        WHERE project_id = ${input.projectId}
          AND (id IN ${sql.in(duplicateIds)} OR merged_into IN ${sql.in(duplicateIds)})`;
      for (const row of rows) {
        if (row.id === input.id || row.mergedInto === input.id) continue;
        const merged = yield* readSummary({ projectId: input.projectId, id: row.id });
        yield* events.recordFindingStatusChanged(merged, {
          from: merged.status,
          transition: "merged",
        });
      }
      return yield* readSummary(input);
    },
    sql.withTransaction,
    Effect.mapError(storageError),
  );

  const unmerge = Effect.fn("FindingsService.unmerge")(
    function* (input: FindingKey) {
      yield* requireProject(input.projectId);
      const before = yield* readSummary(input);
      yield* sql`UPDATE project_findings SET merged_into = NULL
        WHERE project_id = ${input.projectId} AND id = ${input.id}`;
      const after = yield* readSummary(input);
      if (before.mergedInto !== null)
        yield* events.recordFindingStatusChanged(after, {
          from: after.status,
          transition: "unmerged",
        });
      return after;
    },
    sql.withTransaction,
    Effect.mapError(storageError),
  );

  const remove = Effect.fn("FindingsService.delete")(
    function* (input: FindingKey) {
      yield* requireProject(input.projectId);
      const rows =
        yield* sql`DELETE FROM project_findings WHERE project_id = ${input.projectId} AND id = ${input.id} RETURNING id`;
      if (rows.length === 0) return yield* new FindingError({ reason: "not-found" });
      // Spelled out so they hold on a connection without foreign keys enabled.
      yield* sql`UPDATE project_findings SET merged_into = NULL WHERE merged_into = ${input.id}`;
      yield* sql`DELETE FROM finding_workflow_runs WHERE finding_id = ${input.id}`;
      yield* sql`DELETE FROM finding_assets WHERE finding_id = ${input.id}`;
    },
    sql.withTransaction,
    Effect.mapError(storageError),
  );

  // Repeating a link changes nothing, so a retried start keeps the first run's base commit.
  const linkWorkflowRun = Effect.fn("FindingsService.linkWorkflowRun")(function* (
    input: FindingKey & { readonly threadId: ThreadId; readonly templateId: string },
  ) {
    const project = yield* requireProject(input.projectId);
    const threads = yield* sql<{ readonly worktreePath: string | null }>`
      SELECT json_extract(payload_json, '$.worktreePath') AS "worktreePath"
      FROM orchestration_v2_projection_threads
      WHERE thread_id = ${input.threadId} AND project_id = ${input.projectId} AND deleted_at IS NULL`;
    const thread = threads[0];
    if (thread === undefined) return yield* new FindingError({ reason: "invalid-reference" });
    // The checkout's commit as the run starts; a later read lists what was committed after it.
    const head = yield* git
      .execute({
        operation: "FindingsService.linkWorkflowRun",
        cwd: thread.worktreePath ?? project.workspaceRoot,
        args: ["rev-parse", "--verify", "--quiet", "HEAD"],
        allowNonZeroExit: true,
        timeoutMs: 5_000,
      })
      .pipe(Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }));
    const baseCommit = head === null || head.exitCode !== 0 ? null : head.stdout.trim() || null;
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    yield* sql`INSERT INTO finding_workflow_runs (finding_id, thread_id, template_id, base_commit, started_at)
      VALUES (${input.id}, ${input.threadId}, ${input.templateId}, ${baseCommit}, ${startedAt})
      ON CONFLICT (finding_id, thread_id) DO NOTHING`;
  }, Effect.mapError(storageError));

  const startWorkflow: FindingsService["Service"]["startWorkflow"] = Effect.fn(
    "FindingsService.startWorkflow",
  )(function* ({ id, ...input }) {
    const key = { projectId: input.projectId, id };
    const finding = yield* read(key).pipe(
      Effect.flatMap((found) => decodeFinding(found.finding)),
      Effect.mapError(storageError),
    );
    const result = yield* workflows.start({
      ...input,
      inputs:
        (input.inputs.finding ?? "").trim() === ""
          ? { ...input.inputs, finding: renderFindingInput(finding) }
          : input.inputs,
      tags: [...(input.tags ?? []), findingTag(id)],
    });
    // The thread runs either way and its tag still names the finding, so a failed record is
    // logged, not returned: an error here would report a started workflow as not started.
    yield* linkWorkflowRun({
      ...key,
      threadId: result.threadId,
      templateId: input.templateId,
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not record a workflow run on its finding.", {
          reason: cause.reason,
          cause,
        }),
      ),
    );
    return result;
  });

  return FindingsService.of({
    create,
    list,
    get,
    updateStatus,
    delete: remove,
    merge,
    unmerge,
    startWorkflow,
  });
});

// Events are an outbox written in the finding's own transaction, so the recorder is private.
export const layer = Layer.effect(FindingsService, make).pipe(
  Layer.provide(NotificationEvents.layer),
);
