import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS swarms (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projection_projects(project_id) ON DELETE CASCADE,
      command_id TEXT NOT NULL UNIQUE,
      goal TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running', 'stopped')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS swarms_project_idx ON swarms(project_id, created_at, id)`;
  yield* sql`
    CREATE TABLE IF NOT EXISTS swarm_members (
      swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
      handle TEXT NOT NULL,
      thread_id TEXT NOT NULL UNIQUE,
      model_selection_json TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      last_read_number INTEGER NOT NULL DEFAULT 0,
      wake_run_id TEXT,
      PRIMARY KEY (swarm_id, handle)
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS swarm_forum_posts (
      swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
      number INTEGER NOT NULL CHECK (number >= 1),
      author_handle TEXT NOT NULL,
      reply_to INTEGER,
      body TEXT NOT NULL CHECK (length(body) > 0),
      created_at TEXT NOT NULL,
      PRIMARY KEY (swarm_id, number),
      FOREIGN KEY (swarm_id, reply_to) REFERENCES swarm_forum_posts(swarm_id, number)
    )
  `;
});
