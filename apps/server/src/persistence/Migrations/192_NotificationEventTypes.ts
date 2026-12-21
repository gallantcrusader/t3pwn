import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Widens the outbox type check without losing queued events or deliveries. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE notification_deliveries RENAME TO notification_deliveries_old`;
  yield* sql`ALTER TABLE notification_events RENAME TO notification_events_old`;
  yield* sql`
    CREATE TABLE notification_events (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projection_projects(project_id) ON DELETE CASCADE,
      assessment_id TEXT,
      finding_id TEXT,
      type TEXT NOT NULL CHECK (type IN (
        'finding.created', 'finding.status_changed', 'assessment.finished',
        'approval.pending', 'retest.completed', 'assessment.blocked'
      )),
      severity TEXT CHECK (severity IS NULL OR severity IN ('critical', 'high', 'medium', 'low', 'info')),
      snapshot_json TEXT NOT NULL DEFAULT '{}',
      fanned_out_at TEXT,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`INSERT INTO notification_events SELECT * FROM notification_events_old`;
  yield* sql`
    CREATE TABLE notification_deliveries (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES notification_events(id) ON DELETE CASCADE,
      channel_id TEXT NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT NOT NULL,
      lease_until TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (event_id, channel_id)
    )
  `;
  yield* sql`INSERT INTO notification_deliveries SELECT * FROM notification_deliveries_old`;
  yield* sql`DROP TABLE notification_deliveries_old`;
  yield* sql`DROP TABLE notification_events_old`;
  yield* sql`CREATE INDEX idx_notification_events_project
    ON notification_events(project_id, created_at DESC, id DESC)`;
  yield* sql`CREATE INDEX idx_notification_events_pending_fan_out
    ON notification_events(created_at) WHERE fanned_out_at IS NULL`;
  yield* sql`CREATE INDEX idx_notification_deliveries_due
    ON notification_deliveries(next_attempt_at) WHERE status IN ('pending', 'sending')`;
  yield* sql`CREATE INDEX idx_notification_deliveries_channel
    ON notification_deliveries(channel_id, created_at DESC)`;

  yield* sql`DROP TRIGGER IF EXISTS trg_assessments_finished_notification`;
  yield* sql`
    CREATE TRIGGER trg_assessments_finished_notification
    AFTER UPDATE OF status ON assessments
    WHEN NEW.status IN ('done', 'timeout', 'stopped', 'failed')
      AND OLD.status NOT IN ('done', 'timeout', 'stopped', 'failed')
      AND NEW.deleted_at IS NULL
    BEGIN
      INSERT INTO notification_events
        (id, project_id, assessment_id, finding_id, type, severity, snapshot_json, created_at)
      VALUES (
        lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2)
          || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2)
          || '-' || hex(randomblob(6))),
        NEW.project_id, NEW.id, NULL, 'assessment.finished', NULL,
        json_object('title', NEW.title, 'severity', NULL, 'status', NULL,
          'assessmentStatus', NEW.status, 'assetIds', json('[]')),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      );
    END
  `;
});
