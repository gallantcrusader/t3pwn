import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Credentials never live here: config_json holds the destination and a flag, the secret
  // itself goes to the server secret store under the channel's id.
  yield* sql`
    CREATE TABLE IF NOT EXISTS notification_channels (
      id TEXT PRIMARY KEY,
      project_id TEXT REFERENCES projection_projects(project_id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('webhook', 'email', 'telegram', 'dingtalk', 'feishu', 'wecom')),
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
      config_json TEXT NOT NULL DEFAULT '{}',
      filters_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_notification_channels_project
    ON notification_channels(project_id)`;

  // Events outlive the finding they describe, so finding_id is not a foreign key.
  yield* sql`
    CREATE TABLE IF NOT EXISTS notification_events (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projection_projects(project_id) ON DELETE CASCADE,
      assessment_id TEXT,
      finding_id TEXT,
      type TEXT NOT NULL CHECK (type IN ('finding.created', 'finding.status_changed', 'assessment.finished')),
      severity TEXT CHECK (severity IS NULL OR severity IN ('critical', 'high', 'medium', 'low', 'info')),
      snapshot_json TEXT NOT NULL DEFAULT '{}',
      fanned_out_at TEXT,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_notification_events_project
    ON notification_events(project_id, created_at DESC, id DESC)`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_notification_events_pending_fan_out
    ON notification_events(created_at) WHERE fanned_out_at IS NULL`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS notification_deliveries (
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
  yield* sql`CREATE INDEX IF NOT EXISTS idx_notification_deliveries_due
    ON notification_deliveries(next_attempt_at) WHERE status IN ('pending', 'sending')`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_notification_deliveries_channel
    ON notification_deliveries(channel_id, created_at DESC)`;
});
