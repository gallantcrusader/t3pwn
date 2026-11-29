import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS project_findings (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projection_projects(project_id) ON DELETE CASCADE,
      thread_id TEXT,
      turn_id TEXT,
      severity TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low', 'info')),
      title TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open', 'confirmed', 'fixed', 'false-positive', 'wont-fix')),
      created_at TEXT NOT NULL,
      description TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      suggested_fix TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS project_findings_project_idx ON project_findings(project_id, created_at, id)`;
});
