import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS event_triggers (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projection_projects(project_id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
      event_type TEXT NOT NULL CHECK (event_type IN (
        'finding.created', 'finding.status_changed', 'assessment.finished',
        'approval.pending', 'retest.completed', 'assessment.blocked'
      )),
      template_id TEXT NOT NULL,
      model_json TEXT NOT NULL,
      worker_slots INTEGER NOT NULL DEFAULT 3 CHECK (worker_slots BETWEEN 1 AND 8),
      min_severity TEXT CHECK (min_severity IS NULL OR min_severity IN ('critical', 'high', 'medium', 'low', 'info')),
      last_run_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_event_triggers_project
    ON event_triggers(project_id, created_at)`;
  yield* sql`
    CREATE TABLE IF NOT EXISTS event_trigger_runs (
      trigger_id TEXT NOT NULL REFERENCES event_triggers(id) ON DELETE CASCADE,
      event_id TEXT NOT NULL REFERENCES notification_events(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('started', 'skipped_loop', 'failed')),
      assessment_id TEXT REFERENCES assessments(id) ON DELETE SET NULL,
      error TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (trigger_id, event_id)
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_event_trigger_runs_trigger
    ON event_trigger_runs(trigger_id, created_at)`;
});
