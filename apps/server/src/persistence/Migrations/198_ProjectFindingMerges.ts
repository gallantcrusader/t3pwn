import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(project_findings)`;
  const has = (name: string) => columns.some((column) => column.name === name);
  if (!has("merged_into")) {
    yield* sql`ALTER TABLE project_findings
      ADD COLUMN merged_into TEXT REFERENCES project_findings(id) ON DELETE SET NULL`;
  }
  if (!has("idempotency_key")) {
    yield* sql`ALTER TABLE project_findings ADD COLUMN idempotency_key TEXT`;
  }
  yield* sql`CREATE INDEX IF NOT EXISTS project_findings_merged_into_idx
    ON project_findings(merged_into) WHERE merged_into IS NOT NULL`;
  // A key belongs to the reporting thread; reports with no thread share one scope per project.
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS project_findings_idempotency_idx
    ON project_findings(project_id, COALESCE(thread_id, ''), idempotency_key)
    WHERE idempotency_key IS NOT NULL`;
});
