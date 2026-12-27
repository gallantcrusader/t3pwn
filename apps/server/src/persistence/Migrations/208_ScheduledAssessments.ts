import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const addColumn = Effect.fnUntraced(function* (table: string, name: string, definition: string) {
    const columns = yield* sql.unsafe<{ readonly name: string }>(`PRAGMA table_info(${table})`);
    if (columns.some((column) => column.name === name)) return;
    yield* sql.unsafe(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  });

  yield* addColumn("scheduled_tasks", "assessment_json", "TEXT");
  yield* addColumn("assessment_templates", "revision", "INTEGER NOT NULL DEFAULT 1");
  // No foreign key: deleting a schedule keeps the assessments it started.
  yield* addColumn("assessments", "scheduled_task_id", "TEXT");
  yield* sql`CREATE INDEX IF NOT EXISTS idx_assessments_scheduled_task
    ON assessments(scheduled_task_id, created_at) WHERE scheduled_task_id IS NOT NULL`;
});
