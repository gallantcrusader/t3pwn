import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Claim numbers come from `swarms.board_claims` and a claim's evidence numbers from its
// `evidence_numbers`. Neither is reused, so deleting is a real DELETE (a claim's cascades to its
// evidence and moves). `board_seq` rises once per board write: `entered_seq`, `changed_seq` and
// each evidence and move row's `seq` are values of it.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const addColumn = Effect.fnUntraced(function* (table: string, name: string, definition: string) {
    const columns = yield* sql.unsafe<{ readonly name: string }>(`PRAGMA table_info(${table})`);
    if (columns.some((column) => column.name === name)) return;
    yield* sql.unsafe(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  });
  yield* addColumn("swarms", "board_seq", "INTEGER NOT NULL DEFAULT 0");
  yield* addColumn("swarms", "board_claims", "INTEGER NOT NULL DEFAULT 0");
  yield* addColumn("swarm_members", "last_board_seq", "INTEGER NOT NULL DEFAULT 0");
  // ChatAttachment[] and SwarmPostFile[]. NULL means none.
  yield* addColumn("swarm_forum_posts", "uploads_json", "TEXT");
  yield* addColumn("swarm_forum_posts", "files_json", "TEXT");

  yield* sql`
    CREATE TABLE IF NOT EXISTS swarm_board_claims (
      swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
      number INTEGER NOT NULL CHECK (number >= 1),
      column_name TEXT NOT NULL CHECK (column_name IN ('fact', 'dubious', 'false')),
      statement TEXT NOT NULL,
      author_kind TEXT NOT NULL CHECK (author_kind IN ('agent', 'user')),
      author_handle TEXT NOT NULL DEFAULT '',
      author_label TEXT,
      author_session TEXT,
      created_at TEXT NOT NULL,
      entered_seq INTEGER NOT NULL,
      changed_seq INTEGER NOT NULL,
      evidence_numbers INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (swarm_id, number)
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS swarm_board_evidence (
      swarm_id TEXT NOT NULL,
      claim_number INTEGER NOT NULL,
      ordinal INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      stance TEXT NOT NULL CHECK (stance IN ('supports', 'opposes')),
      note TEXT NOT NULL,
      post_number INTEGER,
      file_path TEXT,
      url TEXT,
      output TEXT,
      author_kind TEXT NOT NULL CHECK (author_kind IN ('agent', 'user')),
      author_handle TEXT NOT NULL DEFAULT '',
      author_label TEXT,
      author_session TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (swarm_id, claim_number, ordinal),
      FOREIGN KEY (swarm_id, claim_number)
        REFERENCES swarm_board_claims(swarm_id, number) ON DELETE CASCADE
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS swarm_board_moves (
      swarm_id TEXT NOT NULL,
      claim_number INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      from_column TEXT NOT NULL CHECK (from_column IN ('fact', 'dubious', 'false')),
      to_column TEXT NOT NULL CHECK (to_column IN ('fact', 'dubious', 'false')),
      reason TEXT NOT NULL,
      author_kind TEXT NOT NULL CHECK (author_kind IN ('agent', 'user')),
      author_handle TEXT NOT NULL DEFAULT '',
      author_label TEXT,
      author_session TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (swarm_id, claim_number, seq),
      FOREIGN KEY (swarm_id, claim_number)
        REFERENCES swarm_board_claims(swarm_id, number) ON DELETE CASCADE
    )
  `;
});
