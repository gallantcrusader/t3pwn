import {
  NotificationEventSnapshot,
  type NotificationEventType,
} from "@t3tools/contracts/notification";
import { type AssessmentId } from "@t3tools/contracts/assessment";
import {
  type FindingId,
  type FindingStatus,
  type FindingSummary,
} from "@t3tools/contracts/finding";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

const encodeSnapshot = Schema.encodeEffect(Schema.fromJsonString(NotificationEventSnapshot));

/**
 * Writes notification events as an outbox: called inside the transaction that changes the
 * finding, so an event exists exactly when the change committed. Nothing here touches the
 * network; the notification dispatcher fans events out after commit.
 */
export class NotificationEvents extends Context.Service<
  NotificationEvents,
  {
    readonly recordFindingCreated: (
      finding: FindingSummary,
    ) => Effect.Effect<void, SqlError.SqlError | Schema.SchemaError>;
    readonly recordFindingStatusChanged: (
      finding: FindingSummary,
      change: {
        readonly from: FindingStatus;
        readonly transition?: "status" | "merged" | "unmerged";
      },
    ) => Effect.Effect<void, SqlError.SqlError | Schema.SchemaError>;
    readonly recordApprovalPending: (input: {
      readonly projectId: ProjectId;
      readonly assessmentId: AssessmentId | null;
      readonly approvalId: string;
      readonly toolName: string;
    }) => Effect.Effect<void, SqlError.SqlError | Schema.SchemaError>;
    readonly recordRetestCompleted: (input: {
      readonly finding: FindingSummary;
      readonly assessmentId: AssessmentId | null;
      readonly retestId: string;
      readonly verdict: string;
    }) => Effect.Effect<void, SqlError.SqlError | Schema.SchemaError>;
    readonly recordAssessmentBlocked: (input: {
      readonly projectId: ProjectId;
      readonly assessmentId: AssessmentId;
      readonly title: string;
      readonly intentId: string;
      readonly reason: string;
    }) => Effect.Effect<void, SqlError.SqlError | Schema.SchemaError>;
  }
>()("t3/notifications/NotificationEvents") {}

const snapshotOf = (finding: FindingSummary): NotificationEventSnapshot => ({
  title: finding.title,
  severity: finding.severity,
  status: finding.status,
  threadId: finding.threadId,
  mergedInto: finding.mergedInto,
  assetIds: finding.assetIds,
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;

  const insert = Effect.fn("NotificationEvents.insert")(function* (input: {
    projectId: ProjectId;
    assessmentId: AssessmentId | null;
    findingId: FindingId | null;
    type: NotificationEventType;
    severity: FindingSummary["severity"] | null;
    snapshot: NotificationEventSnapshot;
  }) {
    const id = yield* random.uuidV4();
    const snapshotJson = yield* encodeSnapshot(input.snapshot);
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    yield* sql`INSERT INTO notification_events
      (id, project_id, assessment_id, finding_id, type, severity, snapshot_json, created_at)
      VALUES (${id}, ${input.projectId}, ${input.assessmentId}, ${input.findingId},
        ${input.type}, ${input.severity}, ${snapshotJson}, ${createdAt})`;
  });

  const findingAssessmentId = (finding: FindingSummary) =>
    sql<{ readonly assessmentId: string | null }>`SELECT (
      SELECT assessment_id FROM assessment_workers WHERE thread_id = ${finding.threadId}
      UNION ALL
      SELECT id FROM assessments
      WHERE planner_thread_id = ${finding.threadId} OR control_thread_id = ${finding.threadId}
      LIMIT 1
    ) AS "assessmentId"`.pipe(
      Effect.map((rows) => (rows[0]?.assessmentId ?? null) as AssessmentId | null),
    );

  const recordFindingCreated = Effect.fn("NotificationEvents.recordFindingCreated")(function* (
    finding: FindingSummary,
  ) {
    yield* insert({
      projectId: finding.projectId,
      assessmentId: yield* findingAssessmentId(finding),
      findingId: finding.id,
      type: "finding.created",
      severity: finding.severity,
      snapshot: snapshotOf(finding),
    });
  });
  const recordFindingStatusChanged: NotificationEvents["Service"]["recordFindingStatusChanged"] =
    Effect.fn("NotificationEvents.recordFindingStatusChanged")(function* (finding, change) {
      yield* insert({
        projectId: finding.projectId,
        assessmentId: yield* findingAssessmentId(finding),
        findingId: finding.id,
        type: "finding.status_changed",
        severity: finding.severity,
        snapshot: {
          ...snapshotOf(finding),
          previousStatus: change.from,
          transition: change.transition ?? "status",
        },
      });
    });
  const recordApprovalPending: NotificationEvents["Service"]["recordApprovalPending"] = Effect.fn(
    "NotificationEvents.recordApprovalPending",
  )(function* (input) {
    yield* insert({
      projectId: input.projectId,
      assessmentId: input.assessmentId,
      findingId: null,
      type: "approval.pending",
      severity: null,
      snapshot: {
        title: input.toolName,
        severity: null,
        status: null,
        assetIds: [],
        approvalId: input.approvalId,
        toolName: input.toolName,
      },
    });
  });
  const recordRetestCompleted: NotificationEvents["Service"]["recordRetestCompleted"] = Effect.fn(
    "NotificationEvents.recordRetestCompleted",
  )(function* (input) {
    yield* insert({
      projectId: input.finding.projectId,
      assessmentId: input.assessmentId,
      findingId: input.finding.id,
      type: "retest.completed",
      severity: input.finding.severity,
      snapshot: {
        ...snapshotOf(input.finding),
        retestId: input.retestId,
        verdict: input.verdict,
      },
    });
  });
  const recordAssessmentBlocked: NotificationEvents["Service"]["recordAssessmentBlocked"] =
    Effect.fn("NotificationEvents.recordAssessmentBlocked")(function* (input) {
      yield* insert({
        projectId: input.projectId,
        assessmentId: input.assessmentId,
        findingId: null,
        type: "assessment.blocked",
        severity: null,
        snapshot: {
          title: input.title,
          severity: null,
          status: null,
          assetIds: [],
          intentId: input.intentId,
          blockedReason: input.reason,
        },
      });
    });

  return NotificationEvents.of({
    recordFindingCreated,
    recordFindingStatusChanged,
    recordApprovalPending,
    recordRetestCompleted,
    recordAssessmentBlocked,
  });
});

export const layer = Layer.effect(NotificationEvents, make);
