import {
  NotificationEventSnapshot,
  type FindingStatus,
  type FindingSummary,
  type NotificationEventType,
} from "@t3tools/contracts";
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

  const insert = Effect.fn("NotificationEvents.insert")(function* (
    finding: FindingSummary,
    type: NotificationEventType,
    snapshot: NotificationEventSnapshot,
  ) {
    const id = yield* random.uuidV4();
    const snapshotJson = yield* encodeSnapshot(snapshot);
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    // A finding reported from an assessment's worker, planner or control thread belongs to it.
    yield* sql`INSERT INTO notification_events
      (id, project_id, assessment_id, finding_id, type, severity, snapshot_json, created_at)
      VALUES (${id}, ${finding.projectId}, (
        SELECT assessment_id FROM assessment_workers WHERE thread_id = ${finding.threadId}
        UNION ALL
        SELECT id FROM assessments
        WHERE planner_thread_id = ${finding.threadId} OR control_thread_id = ${finding.threadId}
        LIMIT 1
      ), ${finding.id}, ${type}, ${finding.severity}, ${snapshotJson}, ${createdAt})`;
  });

  const recordFindingCreated = Effect.fn("NotificationEvents.recordFindingCreated")(function* (
    finding: FindingSummary,
  ) {
    yield* insert(finding, "finding.created", snapshotOf(finding));
  });
  const recordFindingStatusChanged: NotificationEvents["Service"]["recordFindingStatusChanged"] =
    Effect.fn("NotificationEvents.recordFindingStatusChanged")(function* (finding, change) {
      yield* insert(finding, "finding.status_changed", {
        ...snapshotOf(finding),
        previousStatus: change.from,
        transition: change.transition ?? "status",
      });
    });

  return NotificationEvents.of({ recordFindingCreated, recordFindingStatusChanged });
});

export const layer = Layer.effect(NotificationEvents, make);
