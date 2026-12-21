import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS traffic_evidence_snapshots (
      id TEXT PRIMARY KEY,
      source_traffic_id INTEGER NOT NULL UNIQUE,
      captured_at INTEGER NOT NULL,
      url TEXT NOT NULL,
      method TEXT NOT NULL,
      status INTEGER NOT NULL,
      content_type TEXT NOT NULL DEFAULT '',
      req_head TEXT NOT NULL,
      resp_head TEXT NOT NULL,
      req_hash TEXT NOT NULL,
      resp_hash TEXT NOT NULL,
      req_len INTEGER NOT NULL,
      resp_len INTEGER NOT NULL,
      req_body BLOB,
      resp_body BLOB,
      req_preview TEXT NOT NULL DEFAULT '',
      resp_preview TEXT NOT NULL DEFAULT '',
      req_body_truncated INTEGER NOT NULL DEFAULT 0,
      resp_body_truncated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_traffic_evidence_captured
    ON traffic_evidence_snapshots(captured_at DESC)`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS finding_traffic_bindings (
      id TEXT PRIMARY KEY,
      finding_id TEXT NOT NULL REFERENCES project_findings(id) ON DELETE CASCADE,
      snapshot_id TEXT NOT NULL REFERENCES traffic_evidence_snapshots(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'supporting' CHECK (role IN (
        'request', 'response', 'supporting', 'exploit', 'verification'
      )),
      note TEXT NOT NULL DEFAULT '',
      position INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(finding_id, snapshot_id)
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_finding_traffic_bindings_finding
    ON finding_traffic_bindings(finding_id, position)`;

  const findingColumns = yield* sql<{ readonly name: string }>`PRAGMA table_info(project_findings)`;
  if (!findingColumns.some((column) => column.name === "evidence_kind")) {
    yield* sql`ALTER TABLE project_findings ADD COLUMN evidence_kind TEXT NOT NULL DEFAULT 'source'`;
  }

  const assessmentColumns = yield* sql<{ readonly name: string }>`PRAGMA table_info(assessments)`;
  if (!assessmentColumns.some((column) => column.name === "traffic_capture_enabled")) {
    yield* sql`ALTER TABLE assessments ADD COLUMN traffic_capture_enabled INTEGER NOT NULL DEFAULT 0`;
  }
});
