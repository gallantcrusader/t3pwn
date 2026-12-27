import { AssessmentTemplateId } from "@t3tools/contracts/assessmentOperations";
import {
  EventTrigger,
  EventTriggerError,
  EventTriggerKey,
  EventTriggerListInput,
  EventTriggerListResult,
  EventTriggerTickResult,
  EventTriggerUpsertInput,
} from "@t3tools/contracts/eventTrigger";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { type FindingSeverity } from "@t3tools/contracts/finding";
import { type NotificationEventType } from "@t3tools/contracts/notification";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import * as AssessmentEngine from "./AssessmentEngine.ts";
import * as AssessmentOperations from "./AssessmentOperationsService.ts";

export class EventTriggerService extends Context.Service<
  EventTriggerService,
  {
    readonly list: (
      input: EventTriggerListInput,
    ) => Effect.Effect<EventTriggerListResult, EventTriggerError>;
    readonly upsert: (
      input: EventTriggerUpsertInput,
    ) => Effect.Effect<EventTrigger, EventTriggerError>;
    readonly delete: (id: EventTriggerKey["id"]) => Effect.Effect<void, EventTriggerError>;
    readonly tick: Effect.Effect<EventTriggerTickResult, EventTriggerError>;
    readonly start: (options?: { readonly intervalMs?: number }) => Effect.Effect<void>;
  }
>()("t3/assessments/EventTriggerService") {}

interface TriggerRow {
  readonly id: string;
  readonly project_id: string;
  readonly name: string;
  readonly enabled: number;
  readonly event_type: NotificationEventType;
  readonly template_id: string;
  readonly model_json: string;
  readonly worker_slots: number;
  readonly min_severity: FindingSeverity | null;
  readonly last_run_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface DueRow {
  readonly eventId: string;
  readonly projectId: string;
  readonly assessmentId: string | null;
  readonly eventType: NotificationEventType;
  readonly eventTitle: string;
  readonly severity: FindingSeverity | null;
  readonly triggerId: string;
  readonly triggerName: string;
  readonly templateId: string;
  readonly modelJson: string;
  readonly workerSlots: number;
  readonly minSeverity: FindingSeverity | null;
}

const isTriggerError = Schema.is(EventTriggerError);
const storageError = (cause: unknown) =>
  isTriggerError(cause) ? cause : new EventTriggerError({ reason: "storage", cause });
const withStorageErrors = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, EventTriggerError, R> => Effect.mapError(effect, storageError);

const decodeTrigger = Schema.decodeUnknownEffect(EventTrigger);
const decodeModel = Schema.decodeUnknownEffect(Schema.fromJsonString(ModelSelection));
const encodeModel = Schema.encodeEffect(Schema.fromJsonString(ModelSelection));

const toTrigger = Effect.fn("EventTriggerService.toTrigger")(function* (row: TriggerRow) {
  const modelSelection = yield* decodeModel(row.model_json);
  return yield* decodeTrigger({
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    enabled: row.enabled === 1,
    eventType: row.event_type,
    templateId: row.template_id,
    modelSelection,
    workerSlots: row.worker_slots,
    minSeverity: row.min_severity,
    lastRunAt: row.last_run_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}, Effect.mapError(storageError));

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export const layer = Layer.effect(
  EventTriggerService,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const random = yield* SecureRandom.SecureRandom;
    const operations = yield* AssessmentOperations.AssessmentOperationsService;
    const engine = yield* AssessmentEngine.AssessmentEngine;
    const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

    const list: EventTriggerService["Service"]["list"] = Effect.fn("EventTriggerService.list")(
      function* (input) {
        const rows = yield* withStorageErrors(
          sql<TriggerRow>`SELECT * FROM event_triggers
            WHERE project_id = ${input.projectId} ORDER BY created_at, id`,
        );
        return { triggers: yield* Effect.forEach(rows, toTrigger) };
      },
    );

    const upsert: EventTriggerService["Service"]["upsert"] = Effect.fn(
      "EventTriggerService.upsert",
    )(function* (input) {
      const now = yield* nowIso;
      const id = input.id ?? `event-trigger-${yield* random.uuidV4()}`;
      const existing = yield* withStorageErrors(
        sql<TriggerRow>`SELECT * FROM event_triggers WHERE id = ${id}`,
      );
      if (input.id !== undefined && existing[0] === undefined) {
        return yield* new EventTriggerError({ reason: "not-found" });
      }
      const modelJson = yield* encodeModel(input.modelSelection).pipe(
        Effect.mapError(storageError),
      );
      const rows = yield* withStorageErrors(
        sql<TriggerRow>`INSERT INTO event_triggers
            (id, project_id, name, enabled, event_type, template_id, model_json, worker_slots,
              min_severity, last_run_at, created_at, updated_at)
            VALUES (${id}, ${input.projectId}, ${input.name}, ${input.enabled === false ? 0 : 1},
              ${input.eventType}, ${input.templateId}, ${modelJson},
              ${input.workerSlots ?? 3}, ${input.minSeverity ?? null}, NULL, ${now}, ${now})
            ON CONFLICT(id) DO UPDATE SET
              project_id = excluded.project_id, name = excluded.name, enabled = excluded.enabled,
              event_type = excluded.event_type, template_id = excluded.template_id,
              model_json = excluded.model_json, worker_slots = excluded.worker_slots,
              min_severity = excluded.min_severity, updated_at = excluded.updated_at
            RETURNING *`,
      );
      const row = rows[0];
      if (row === undefined) return yield* new EventTriggerError({ reason: "storage" });
      return yield* toTrigger(row);
    });

    const remove: EventTriggerService["Service"]["delete"] = Effect.fn(
      "EventTriggerService.delete",
    )(function* (id) {
      yield* withStorageErrors(sql`DELETE FROM event_triggers WHERE id = ${id}`);
    });

    const tickEffect = Effect.fn("EventTriggerService.tick")(function* () {
      const due = yield* withStorageErrors(
        sql<DueRow>`
            SELECT e.id AS "eventId", e.project_id AS "projectId",
              e.assessment_id AS "assessmentId", e.type AS "eventType",
              COALESCE(json_extract(e.snapshot_json, '$.title'), '') AS "eventTitle",
              e.severity, t.id AS "triggerId", t.name AS "triggerName",
              t.template_id AS "templateId", t.model_json AS "modelJson",
              t.worker_slots AS "workerSlots", t.min_severity AS "minSeverity"
            FROM notification_events AS e
            JOIN event_triggers AS t
              ON t.project_id = e.project_id AND t.enabled = 1 AND t.event_type = e.type
            WHERE NOT EXISTS (
              SELECT 1 FROM event_trigger_runs AS r
              WHERE r.trigger_id = t.id AND r.event_id = e.id
            )
            ORDER BY e.created_at, e.id LIMIT 20`,
      );
      let started = 0;
      let skipped = 0;
      let failed = 0;
      for (const row of due) {
        const now = yield* nowIso;
        if (
          row.minSeverity !== null &&
          row.severity !== null &&
          SEVERITY_RANK[row.severity] < SEVERITY_RANK[row.minSeverity]
        ) {
          yield* withStorageErrors(sql`INSERT INTO event_trigger_runs
                (trigger_id, event_id, status, assessment_id, error, created_at)
                VALUES (${row.triggerId}, ${row.eventId}, 'skipped_loop', NULL, NULL, ${now})
                ON CONFLICT(trigger_id, event_id) DO NOTHING`);
          skipped++;
          continue;
        }
        if (row.assessmentId !== null) {
          const loop = yield* withStorageErrors(
            sql<{ readonly n: number }>`SELECT COUNT(*) AS n FROM event_trigger_runs
                WHERE trigger_id = ${row.triggerId} AND status = 'started'
                  AND assessment_id = ${row.assessmentId}`,
          );
          if ((loop[0]?.n ?? 0) > 0) {
            yield* withStorageErrors(sql`INSERT INTO event_trigger_runs
                  (trigger_id, event_id, status, assessment_id, error, created_at)
                  VALUES (${row.triggerId}, ${row.eventId}, 'skipped_loop', NULL, NULL, ${now})
                  ON CONFLICT(trigger_id, event_id) DO NOTHING`);
            skipped++;
            continue;
          }
        }
        const claimed = yield* withStorageErrors(sql`INSERT INTO event_trigger_runs
              (trigger_id, event_id, status, assessment_id, error, created_at)
              VALUES (${row.triggerId}, ${row.eventId}, 'failed', NULL, NULL, ${now})
              ON CONFLICT(trigger_id, event_id) DO NOTHING
              RETURNING trigger_id`);
        if (claimed.length === 0) continue;
        const title = `${row.triggerName} · ${row.eventTitle || row.eventType}`.slice(0, 300);
        const modelSelection = yield* decodeModel(row.modelJson).pipe(
          Effect.mapError(storageError),
        );
        const outcome = yield* Effect.gen(function* () {
          const assessment = yield* operations.createFromTemplate({
            templateId: AssessmentTemplateId.make(row.templateId),
            projectId: row.projectId as never,
            title,
            description: `Triggered by ${row.eventType}: ${row.eventTitle}`,
            modelSelection,
            workerSlots: row.workerSlots,
          });
          yield* engine
            .start({
              assessmentId: assessment.id,
              modelSelection,
              workerSlots: row.workerSlots,
            })
            .pipe(Effect.onError(() => engine.delete({ id: assessment.id }).pipe(Effect.ignore)));
          yield* withStorageErrors(sql`UPDATE event_trigger_runs
                SET status = 'started', assessment_id = ${assessment.id}
                WHERE trigger_id = ${row.triggerId} AND event_id = ${row.eventId}`);
          yield* withStorageErrors(sql`UPDATE event_triggers SET last_run_at = ${now}
                WHERE id = ${row.triggerId}`);
          return assessment;
        }).pipe(Effect.result);
        if (Result.isSuccess(outcome)) {
          started++;
        } else {
          failed++;
          yield* withStorageErrors(sql`UPDATE event_trigger_runs SET error = ${String(outcome.failure)}
                WHERE trigger_id = ${row.triggerId} AND event_id = ${row.eventId}`);
        }
      }
      return { started, skipped, failed };
    });
    const tick: EventTriggerService["Service"]["tick"] = tickEffect();

    const start: EventTriggerService["Service"]["start"] = (options) =>
      tick.pipe(
        Effect.catchCause((cause) => Effect.logWarning("Event trigger dispatch failed.", cause)),
        Effect.repeat(Schedule.spaced(options?.intervalMs ?? 5_000)),
        Effect.forkDetach,
        Effect.asVoid,
      );

    return EventTriggerService.of({ list, upsert, delete: remove, tick, start });
  }),
);
