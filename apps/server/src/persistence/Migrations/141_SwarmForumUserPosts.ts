import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// A person's post has no handle. `author_handle` is NOT NULL and SQLite cannot relax that without
// rebuilding the table, so a person's row leaves it empty and `author_kind` says who wrote it.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(swarm_forum_posts)`;
  const has = (name: string) => columns.some((column) => column.name === name);
  if (!has("author_kind")) {
    yield* sql`ALTER TABLE swarm_forum_posts
      ADD COLUMN author_kind TEXT NOT NULL DEFAULT 'agent' CHECK (author_kind IN ('agent', 'user'))`;
  }
  if (!has("author_label")) {
    yield* sql`ALTER TABLE swarm_forum_posts ADD COLUMN author_label TEXT`;
  }
  if (!has("author_session")) {
    yield* sql`ALTER TABLE swarm_forum_posts ADD COLUMN author_session TEXT`;
  }
});
