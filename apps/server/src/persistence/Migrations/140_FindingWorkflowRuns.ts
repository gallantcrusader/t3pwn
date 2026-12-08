import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // thread_id has no foreign key: the link stays after its thread is deleted.
  yield* sql`
    CREATE TABLE IF NOT EXISTS finding_workflow_runs (
      finding_id TEXT NOT NULL REFERENCES project_findings(id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL,
      template_id TEXT NOT NULL,
      base_commit TEXT,
      started_at TEXT NOT NULL,
      PRIMARY KEY (finding_id, thread_id)
    )
  `;
});
