import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS project_learning_settings (
    project_id TEXT PRIMARY KEY REFERENCES projection_projects(project_id) ON DELETE CASCADE,
    suggest_lessons INTEGER NOT NULL CHECK(suggest_lessons IN (0, 1))
  )`;
  yield* sql`CREATE TABLE IF NOT EXISTS project_learning_suggestions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projection_projects(project_id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    text TEXT NOT NULL,
    sources_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending', 'discarded')),
    created_at TEXT NOT NULL,
    discarded_at TEXT
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS project_learning_suggestions_project_status
    ON project_learning_suggestions(project_id, status, id DESC)`;
  yield* sql`CREATE TABLE IF NOT EXISTS project_learning_suggestion_runs (
    run_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projection_projects(project_id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
  )`;
});
