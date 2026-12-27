import { AssessmentId } from "@t3tools/contracts/assessment";
import { CommandId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_RUNTIME_MODE } from "@t3tools/contracts/providerPolicy";
import {
  FindingDeliveryError,
  FindingRetest,
  FindingRetestId,
  type FindingDeepenInput,
  type FindingDeepenResult,
  type FindingRetestCancelInput,
  type FindingRetestInput,
  type FindingRetestListInput,
  type FindingRetestListResult,
  type FindingRetestResult,
  type FindingRetestStatus,
  type FindingRetestVerdictInput,
  type FindingRetestVerdictResult,
} from "@t3tools/contracts/findingDelivery";
import {
  FindingId,
  type Finding,
  type FindingSeverity,
  type FindingStatus,
} from "@t3tools/contracts/finding";
import { TargetAssetId } from "@t3tools/contracts/targetAsset";
import { type OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { findingTag, renderFindingInput } from "@t3tools/shared/securityWorkflows";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as AssessmentEngine from "../assessments/AssessmentEngine.ts";
import * as AssessmentGraph from "../assessments/AssessmentGraphService.ts";
import * as Assessments from "../assessments/AssessmentService.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as NotificationEvents from "../notifications/NotificationEvents.ts";
import * as Findings from "./FindingsService.ts";

export class FindingRetestService extends Context.Service<
  FindingRetestService,
  {
    /**
     * Starts an independent thread that re-checks the finding from a snapshot of it. The thread
     * reports with `recordVerdict`; one retest runs per finding at a time.
     */
    readonly start: (
      input: FindingRetestInput,
    ) => Effect.Effect<FindingRetestResult, FindingDeliveryError>;
    /**
     * Repeating the recorded verdict is a no-op; a different one is a conflict. `fixed` marks the
     * finding fixed once the retest run completed; other verdicts leave its status alone.
     */
    readonly recordVerdict: (
      input: FindingRetestVerdictInput,
    ) => Effect.Effect<FindingRetestVerdictResult, FindingDeliveryError>;
    readonly cancel: (
      input: FindingRetestCancelInput,
    ) => Effect.Effect<FindingRetest, FindingDeliveryError>;
    /** Newest first. */
    readonly list: (
      input: FindingRetestListInput,
    ) => Effect.Effect<FindingRetestListResult, FindingDeliveryError>;
    /**
     * Adds a follow-up intent to the assessment, `derived_from` the finding's graph node (made
     * on first use), and resumes the assessment if it had finished.
     */
    readonly deepen: (
      input: FindingDeepenInput,
    ) => Effect.Effect<FindingDeepenResult, FindingDeliveryError>;
    /** Watches retests a restart left running again. Call once at server start. */
    readonly recover: () => Effect.Effect<void, FindingDeliveryError>;
  }
>()("t3/findings/FindingRetestService") {}

const RETEST_WATCH_SLICE_MS = 10 * 60 * 1_000;
const TERMINAL_ASSESSMENT = new Set(["done", "timeout", "stopped", "failed"]);
const ACTIVE_ASSESSMENT = new Set(["created", "queued", "running", "settling"]);
const SEVERITY_PRIORITY: Record<FindingSeverity, number> = {
  critical: 9,
  high: 8,
  medium: 7,
  low: 6,
  info: 5,
};

const isDeliveryError = Schema.is(FindingDeliveryError);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const storageError = (cause: unknown) =>
  isDeliveryError(cause) ? cause : new FindingDeliveryError({ reason: "storage", cause });
const findingError = (cause: { readonly reason: string }) =>
  cause.reason === "not-found"
    ? new FindingDeliveryError({ reason: "not-found" })
    : new FindingDeliveryError({ reason: "storage", cause });
const conflict = (detail: string) => new FindingDeliveryError({ reason: "conflict", detail });
const errorText = (cause: unknown): string =>
  cause instanceof Error ? cause.message : typeof cause === "string" ? cause : String(cause);

const latestRun = (runs: ReadonlyArray<OrchestrationV2Run>): OrchestrationV2Run | undefined =>
  runs.reduce<OrchestrationV2Run | undefined>(
    (latest, run) => (latest === undefined || run.ordinal > latest.ordinal ? run : latest),
    undefined,
  );

const retestStatusOf = (runStatus: string): FindingRetestStatus =>
  runStatus === "completed" ? "completed" : runStatus === "failed" ? "failed" : "cancelled";

/** The retester's first message: the finding as it is now and how to report back. */
const renderRetestPrompt = (finding: Finding, retestId: string): string =>
  [
    "You are retesting a reported security finding. Verify whether it still reproduces; do not fix it.",
    "Stay inside the engagement scope, reuse the recorded evidence to reproduce, and capture what you observe.",
    "",
    renderFindingInput(finding),
    ...(finding.assetIds.length === 0
      ? []
      : ["", `Affected assets: ${finding.assetIds.join(", ")}`]),
    "",
    "When you are done, call the `finding_retest_verdict` tool exactly once with:",
    `- findingId: ${finding.id}`,
    `- retestId: ${retestId}`,
    '- verdict: "fixed" (no longer reproduces), "not-fixed" (still reproduces), or "inconclusive"',
    "- note: what you ran and what you observed",
  ].join("\n");

interface RetestRow {
  readonly id: string;
  readonly findingId: string;
  readonly assessmentId: string | null;
  readonly threadId: string;
  readonly runId: string | null;
  readonly status: FindingRetestStatus;
  readonly verdict: string | null;
  readonly note: string | null;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly error: string | null;
  readonly projectId: string;
}

const decodeRetest = Schema.decodeUnknownEffect(FindingRetest);
const toRetest = ({ projectId: _projectId, ...row }: RetestRow) =>
  decodeRetest(row).pipe(Effect.mapError(storageError));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const findings = yield* Findings.FindingsService;
  const assessments = yield* Assessments.AssessmentService;
  const graph = yield* AssessmentGraph.AssessmentGraphService;
  const engine = yield* AssessmentEngine.AssessmentEngine;
  const launcher = yield* ThreadLaunch.ThreadLaunchService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const notificationEvents = yield* Effect.serviceOption(NotificationEvents.NotificationEvents);
  // Closes with the layer's scope, interrupting every watcher.
  const watchers = yield* FiberMap.make<string>();

  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const uuid = random.uuidV4().pipe(Effect.mapError(storageError));
  const retestColumns = sql`r.id, r.finding_id AS "findingId", r.assessment_id AS "assessmentId",
    r.thread_id AS "threadId", r.run_id AS "runId", r.status, r.verdict, r.note,
    r.started_at AS "startedAt", r.finished_at AS "finishedAt", r.error, f.project_id AS "projectId"`;

  const readRetest = Effect.fn("FindingRetestService.readRetest")(function* (
    projectId: ProjectId,
    findingId: FindingId,
    retestId: string,
  ) {
    const rows = yield* sql<RetestRow>`SELECT ${retestColumns}
      FROM finding_retests AS r JOIN project_findings AS f ON f.id = r.finding_id
      WHERE r.id = ${retestId} AND r.finding_id = ${findingId} AND f.project_id = ${projectId}`;
    if (rows[0] === undefined) return yield* new FindingDeliveryError({ reason: "not-found" });
    return rows[0];
  });

  const assessmentInProject = Effect.fn("FindingRetestService.assessmentInProject")(function* (
    projectId: ProjectId,
    id: AssessmentId,
  ) {
    const assessment = yield* assessments
      .get(id)
      .pipe(Effect.mapError((cause) => new FindingDeliveryError({ reason: "not-found", cause })));
    if (assessment.projectId !== projectId)
      return yield* new FindingDeliveryError({ reason: "not-found" });
    return assessment;
  });

  const recordActivity = (
    assessmentId: string | null,
    type: string,
    detail: Record<string, unknown>,
    refs: { readonly threadId?: string; readonly runId?: string | null } = {},
  ) =>
    assessmentId === null
      ? Effect.void
      : graph
          .recordActivity({
            assessmentId: AssessmentId.make(assessmentId),
            type,
            worker: "retester",
            detail,
            ...(refs.threadId === undefined ? {} : { threadId: refs.threadId }),
            ...(refs.runId == null ? {} : { runId: refs.runId }),
          })
          .pipe(
            Effect.asVoid,
            Effect.catch((cause) =>
              Effect.logWarning("Could not record retest activity.", { assessmentId, cause }),
            ),
          );

  const markFixed = (projectId: string, findingId: string) =>
    findings
      .updateStatus({
        projectId: ProjectId.make(projectId),
        id: FindingId.make(findingId),
        status: "fixed",
      })
      .pipe(Effect.mapError(findingError));

  const close = Effect.fn("FindingRetestService.close")(
    function* (retestId: string, status: FindingRetestStatus, error: string | null) {
      const now = yield* nowIso;
      const closed = yield* sql<{
        readonly findingId: string;
        readonly assessmentId: string | null;
        readonly threadId: string;
        readonly runId: string | null;
        readonly verdict: string | null;
        readonly projectId: string;
      }>`UPDATE finding_retests
      SET status = ${status}, finished_at = ${now}, error = ${error}
      WHERE id = ${retestId} AND status = 'running'
      RETURNING finding_id AS "findingId", assessment_id AS "assessmentId",
        thread_id AS "threadId", run_id AS "runId", verdict,
        (SELECT project_id FROM project_findings WHERE id = finding_id) AS "projectId"`;
      const row = closed[0];
      // Cancelled, or another watcher already closed it.
      if (row === undefined) return undefined;
      if (status === "completed" && row.verdict === "fixed")
        yield* markFixed(row.projectId, row.findingId);
      return row;
    },
    sql.withTransaction,
    Effect.mapError(storageError),
  );

  const finish = Effect.fn("FindingRetestService.finish")(function* (
    retestId: string,
    status: FindingRetestStatus,
    error: string | null,
  ) {
    const row = yield* close(retestId, status, error);
    if (row === undefined) return;
    yield* recordActivity(
      row.assessmentId,
      "finding_retest_finished",
      { findingId: row.findingId, retestId, status, verdict: row.verdict },
      { threadId: row.threadId, runId: row.runId },
    );
  });

  const watch = Effect.fn("FindingRetestService.watch")(function* (row: {
    readonly id: string;
    readonly projectId: string;
    readonly threadId: string;
    readonly runId: string | null;
  }) {
    while (true) {
      const waited = yield* threads
        .waitForThread({
          projectId: ProjectId.make(row.projectId),
          threadId: ThreadId.make(row.threadId),
          ...(row.runId === null ? {} : { runId: RunId.make(row.runId) }),
          timeoutMs: RETEST_WATCH_SLICE_MS,
        })
        .pipe(
          Effect.map((result) => ({ result, error: null as string | null })),
          Effect.catch((cause) => Effect.succeed({ result: null, error: errorText(cause) })),
        );
      if (waited.result?.timedOut === true) continue;
      const runStatus = waited.result?.run?.status;
      if (runStatus !== undefined && !ThreadManagement.isTerminalRunStatus(runStatus)) continue;
      return yield* finish(
        row.id,
        runStatus === undefined ? "failed" : retestStatusOf(runStatus),
        waited.error ?? (runStatus === undefined ? "retest run not found" : null),
      ).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Retest watcher could not record the outcome.", {
            retestId: row.id,
            cause,
          }),
        ),
      );
    }
  });

  const startWatching = (row: Parameters<typeof watch>[0]) =>
    FiberMap.run(watchers, row.id, watch(row), { onlyIfMissing: true }).pipe(Effect.asVoid);

  const start = Effect.fn("FindingRetestService.start")(function* (input: FindingRetestInput) {
    const finding = yield* findings
      .get({ projectId: input.projectId, id: input.findingId })
      .pipe(Effect.mapError(findingError));
    if (finding.mergedInto !== null)
      return yield* conflict("This finding was merged into another. Retest the primary instead.");
    if (input.assessmentId !== undefined)
      yield* assessmentInProject(input.projectId, input.assessmentId);

    const retestId = FindingRetestId.make(yield* uuid);
    const threadId = ThreadId.make(yield* uuid);
    const startedAt = yield* nowIso;
    const snapshot = yield* encodeJson({
      finding: {
        id: finding.id,
        title: finding.title,
        severity: finding.severity,
        status: finding.status,
        description: finding.description,
        evidence: finding.evidence,
        suggestedFix: finding.suggestedFix,
        assetIds: finding.assetIds,
        trafficSnapshotIds: finding.trafficBindings.map((binding) => binding.snapshotId),
      },
      takenAt: startedAt,
    }).pipe(Effect.mapError(storageError));
    // The partial unique index is the gate, so two concurrent starts cannot both launch.
    const inserted = yield* sql<{ readonly id: string }>`INSERT INTO finding_retests
      (id, finding_id, assessment_id, thread_id, status, snapshot_json, started_at)
      VALUES (${retestId}, ${finding.id}, ${input.assessmentId ?? null}, ${threadId}, 'running',
        ${snapshot}, ${startedAt})
      ON CONFLICT DO NOTHING RETURNING id`.pipe(Effect.mapError(storageError));
    if (inserted.length === 0)
      return yield* conflict("A retest of this finding is already running.");

    const launched = yield* launcher
      .launch({
        commandId: CommandId.make(`finding-retest:${retestId}`),
        threadId,
        projectId: input.projectId,
        title: `Retest · ${finding.title}`.slice(0, 200),
        titleRenamed: true,
        tags: [findingTag(finding.id), "finding-retest"],
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode ?? DEFAULT_RUNTIME_MODE,
        interactionMode: input.interactionMode ?? "default",
        workspaceStrategy: { type: "root" },
        createdBy: "user",
        creationSource: "web",
        initialMessage: { text: renderRetestPrompt(finding, retestId), attachments: [] },
      })
      .pipe(
        Effect.tapError((cause) =>
          Effect.gen(function* () {
            const now = yield* nowIso;
            yield* sql`UPDATE finding_retests SET status = 'failed', finished_at = ${now},
              error = ${errorText(cause).slice(0, 2_000)} WHERE id = ${retestId}`.pipe(
              Effect.ignore,
            );
          }),
        ),
        Effect.mapError((cause) => new FindingDeliveryError({ reason: "launch-failed", cause })),
      );
    const runId = latestRun(launched.projection.runs)?.id ?? null;
    if (runId !== null)
      yield* sql`UPDATE finding_retests SET run_id = ${runId} WHERE id = ${retestId}`.pipe(
        Effect.mapError(storageError),
      );
    yield* recordActivity(
      input.assessmentId ?? null,
      "finding_retest_started",
      { findingId: finding.id, retestId },
      { threadId, runId },
    );
    yield* startWatching({ id: retestId, projectId: input.projectId, threadId, runId });
    return { retestId, threadId, runId };
  });

  const recordVerdict = Effect.fn("FindingRetestService.recordVerdict")(
    function* (input: FindingRetestVerdictInput) {
      const current = yield* readRetest(input.projectId, input.findingId, input.retestId);
      if (current.verdict !== null && current.verdict !== input.verdict)
        return yield* conflict(`This retest already recorded "${current.verdict}".`);
      if (current.status === "failed" || current.status === "cancelled")
        return yield* conflict(`This retest ${current.status}; start a new one.`);
      if (current.verdict === null) {
        const updated = yield* sql<{ readonly status: FindingRetestStatus }>`
          UPDATE finding_retests SET verdict = ${input.verdict}, note = ${input.note ?? null}
          WHERE id = ${input.retestId} AND verdict IS NULL RETURNING status`;
        // Only the write that set the verdict acts on it, after a run that already completed.
        if (updated[0]?.status === "completed" && input.verdict === "fixed")
          yield* markFixed(current.projectId, current.findingId);
        if (updated.length > 0) {
          yield* recordActivity(
            current.assessmentId,
            "finding_retest_verdict",
            { findingId: current.findingId, retestId: current.id, verdict: input.verdict },
            { threadId: current.threadId, runId: current.runId },
          );
          const events = Option.getOrUndefined(notificationEvents);
          if (events !== undefined) {
            const finding = yield* findings.get({
              projectId: ProjectId.make(current.projectId),
              id: FindingId.make(current.findingId),
            });
            yield* events
              .recordRetestCompleted({
                finding,
                assessmentId:
                  current.assessmentId === null ? null : (current.assessmentId as never),
                retestId: current.id,
                verdict: input.verdict,
              })
              .pipe(Effect.ignore);
          }
        }
      }
      const retest = yield* readRetest(input.projectId, input.findingId, input.retestId);
      if (retest.verdict !== input.verdict)
        return yield* conflict(`This retest already recorded "${retest.verdict}".`);
      const status = yield* sql<{ readonly status: FindingStatus }>`SELECT status
        FROM project_findings WHERE id = ${input.findingId}`;
      return { retest: yield* toRetest(retest), findingStatus: status[0]!.status };
    },
    sql.withTransaction,
    Effect.mapError(storageError),
  );

  const cancel = Effect.fn("FindingRetestService.cancel")(function* (
    input: FindingRetestCancelInput,
  ) {
    const current = yield* readRetest(input.projectId, input.findingId, input.retestId);
    if (current.status === "running") {
      yield* FiberMap.remove(watchers, current.id);
      yield* finish(current.id, "cancelled", "cancelled by user");
      yield* threads
        .interruptThread({
          projectId: input.projectId,
          commandId: CommandId.make(`finding-retest-cancel:${yield* uuid}`),
          threadId: ThreadId.make(current.threadId),
          reason: "finding retest cancelled",
        })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not interrupt a cancelled retest.", { cause }),
          ),
        );
    }
    return yield* toRetest(yield* readRetest(input.projectId, input.findingId, input.retestId));
  }, Effect.mapError(storageError));

  const list = Effect.fn("FindingRetestService.list")(
    function* (input: FindingRetestListInput) {
      const rows = yield* sql<RetestRow>`SELECT ${retestColumns}
        FROM finding_retests AS r JOIN project_findings AS f ON f.id = r.finding_id
        WHERE r.finding_id = ${input.findingId} AND f.project_id = ${input.projectId}
        ORDER BY r.started_at DESC, r.rowid DESC LIMIT 50`;
      return { retests: yield* Effect.forEach(rows, toRetest) };
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(storageError),
  );

  const deepen = Effect.fn("FindingRetestService.deepen")(function* (input: FindingDeepenInput) {
    const finding = yield* findings
      .get({ projectId: input.projectId, id: input.findingId })
      .pipe(Effect.mapError(findingError));
    const assessment = yield* assessmentInProject(input.projectId, input.assessmentId);
    if (assessment.status === "deleted")
      return yield* new FindingDeliveryError({ reason: "not-found" });
    const summary =
      input.summary ??
      (
        `Deepen finding "${finding.title}" (${finding.severity}): confirm its impact, look for ` +
        "variants and chained weaknesses on the affected assets, and record what you prove."
      ).slice(0, 4_000);
    const priority = input.priority ?? SEVERITY_PRIORITY[finding.severity];

    const { findingNodeId, intentId } = yield* sql.withTransaction(
      Effect.gen(function* () {
        const existing = yield* sql<{ readonly id: string }>`SELECT id FROM assessment_nodes
            WHERE assessment_id = ${assessment.id} AND kind = 'finding'
              AND json_extract(payload_json, '$.findingId') = ${finding.id}
            ORDER BY created_at, id LIMIT 1`;
        let findingNodeId = existing[0]?.id;
        if (findingNodeId === undefined) {
          findingNodeId = yield* uuid;
          const now = yield* nowIso;
          const payload = yield* encodeJson({
            summary: finding.title,
            findingId: finding.id,
            severity: finding.severity,
            assetIds: finding.assetIds,
          });
          yield* sql`INSERT INTO assessment_nodes
              (id, assessment_id, kind, state, payload_json, priority, created_at, updated_at)
              VALUES (${findingNodeId}, ${assessment.id}, 'finding', ${finding.status},
                ${payload}, ${SEVERITY_PRIORITY[finding.severity]}, ${now}, ${now})`;
          for (const assetId of finding.assetIds)
            yield* sql`INSERT INTO assessment_anchors (node_id, asset_id)
                VALUES (${findingNodeId}, ${assetId}) ON CONFLICT DO NOTHING`;
        }
        const [intent] = yield* assessments
          .addIntents({
            assessmentId: assessment.id,
            summaries: [summary],
            priority,
            assetIds: finding.assetIds.map((id) => TargetAssetId.make(id)),
            parentIds: [findingNodeId],
          })
          .pipe(Effect.mapError(storageError));
        return { findingNodeId, intentId: intent!.id };
      }),
    );
    yield* recordActivity(assessment.id, "finding_deepened", {
      findingId: finding.id,
      findingNodeId,
      intentId,
    });
    const revived = TERMINAL_ASSESSMENT.has(assessment.status);
    if (revived)
      yield* engine
        .control({ id: assessment.id, action: "resume" })
        .pipe(Effect.mapError(storageError));
    else if (ACTIVE_ASSESSMENT.has(assessment.status)) yield* engine.wake(assessment.id);
    return {
      assessmentId: assessment.id,
      intentId,
      findingNodeId,
      summary,
      priority,
      revived,
    };
  }, Effect.mapError(storageError));

  const recover = Effect.fn("FindingRetestService.recover")(function* () {
    const rows = yield* sql<{
      readonly id: string;
      readonly projectId: string;
      readonly threadId: string;
      readonly runId: string | null;
    }>`SELECT r.id, f.project_id AS "projectId", r.thread_id AS "threadId", r.run_id AS "runId"
        FROM finding_retests AS r JOIN project_findings AS f ON f.id = r.finding_id
        WHERE r.status = 'running'`;
    yield* Effect.forEach(rows, startWatching, { discard: true });
  }, Effect.mapError(storageError));

  return FindingRetestService.of({ start, recordVerdict, cancel, list, deepen, recover });
});

export const layer = Layer.effect(FindingRetestService, make);
