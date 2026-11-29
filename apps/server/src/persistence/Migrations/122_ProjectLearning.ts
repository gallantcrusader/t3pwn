import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS project_learning_lessons (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, thread_id TEXT NOT NULL,
    text TEXT NOT NULL, sources_json TEXT NOT NULL, created_at TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS project_learning_lessons_project_id ON project_learning_lessons(project_id, id DESC)`;
  yield* sql`CREATE TABLE IF NOT EXISTS project_security_skills (
    project_id TEXT NOT NULL, skill_id TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
    PRIMARY KEY(project_id, skill_id)
  )`;
});
