import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS finding_retests (
      id TEXT PRIMARY KEY,
      finding_id TEXT NOT NULL REFERENCES project_findings(id) ON DELETE CASCADE,
      assessment_id TEXT REFERENCES assessments(id) ON DELETE SET NULL,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
      verdict TEXT CHECK (verdict IS NULL OR verdict IN ('fixed', 'not-fixed', 'inconclusive')),
      note TEXT,
      snapshot_json TEXT NOT NULL DEFAULT '{}',
      started_at TEXT NOT NULL,
      finished_at TEXT,
      error TEXT
    )
  `;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_finding_retests_running
    ON finding_retests(finding_id) WHERE status = 'running'`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_finding_retests_finding
    ON finding_retests(finding_id, started_at DESC)`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS assessment_reports (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projection_projects(project_id) ON DELETE CASCADE,
      assessment_id TEXT REFERENCES assessments(id) ON DELETE SET NULL,
      format TEXT NOT NULL CHECK (format IN ('markdown', 'json', 'csv')),
      filename TEXT NOT NULL,
      content TEXT NOT NULL CHECK (length(content) <= 4194304),
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_assessment_reports_project
    ON assessment_reports(project_id, created_at DESC, id DESC)`;
});
