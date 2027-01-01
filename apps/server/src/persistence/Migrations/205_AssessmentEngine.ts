import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const addColumns = Effect.fnUntraced(function* (
    table: string,
    columns: ReadonlyArray<readonly [name: string, definition: string]>,
  ) {
    const existing = yield* sql.unsafe<{ readonly name: string }>(`PRAGMA table_info(${table})`);
    for (const [name, definition] of columns) {
      if (!existing.some((column) => column.name === name)) {
        yield* sql.unsafe(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
      }
    }
  });

  yield* addColumns("assessments", [
    ["planner_model_json", "TEXT"],
    ["worker_model_json", "TEXT"],
    ["engine_status", "TEXT NOT NULL DEFAULT 'idle'"],
    ["last_wake_at", "TEXT"],
    ["heartbeat_at", "TEXT"],
    ["stop_requested", "INTEGER NOT NULL DEFAULT 0"],
    ["settled_reason", "TEXT"],
  ]);
  yield* addColumns("assessment_runs", [
    ["attempt", "INTEGER NOT NULL DEFAULT 0"],
    ["worker_slot", "INTEGER"],
    ["heartbeat_at", "TEXT"],
    ["model_json", "TEXT"],
  ]);

  yield* sql`
    CREATE TABLE IF NOT EXISTS assessment_workers (
      assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
      slot INTEGER NOT NULL,
      thread_id TEXT NOT NULL,
      model_json TEXT,
      status TEXT NOT NULL DEFAULT 'idle',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (assessment_id, slot)
    )
  `;

  // One live run per intent: a run row is the claim a completion watcher acts on.
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_assessment_runs_active_intent
    ON assessment_runs(intent_id) WHERE status = 'running' AND intent_id IS NOT NULL`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_assessment_runs_active
    ON assessment_runs(assessment_id) WHERE status = 'running'`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_assessment_runs_intent
    ON assessment_runs(intent_id, status)`;
});
