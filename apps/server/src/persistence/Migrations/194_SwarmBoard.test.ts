import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import SwarmBoard from "./194_SwarmBoard.ts";

it.effect("gives a swarm that already has a forum an empty board, and reruns safely", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* runMigrations({ toMigrationInclusive: 193 });
    yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES ('project', 'Existing project', '/acme/app', '[]', '2026-01-01', '2026-01-01')`;
    yield* sql`INSERT INTO swarms (id, project_id, command_id, goal, status, created_at, updated_at)
        VALUES ('swarm', 'project', 'command', 'Ship it', 'running', '2026-01-01', '2026-01-01')`;
    yield* sql`INSERT INTO swarm_members (swarm_id, handle, thread_id, model_selection_json, ordinal)
        VALUES ('swarm', 'ada', 'thread-ada', '{}', 0)`;
    yield* sql`INSERT INTO swarm_forum_posts (swarm_id, number, author_kind, author_handle, body, created_at)
        VALUES ('swarm', 1, 'agent', 'ada', 'Taking the parser.', '2026-01-01')`;

    expect(yield* runMigrations()).toContainEqual([194, "SwarmBoard"]);
    expect(
      yield* sql`SELECT s.board_seq AS seq, s.board_claims AS claims, m.last_board_seq AS read,
          p.uploads_json AS uploads, p.files_json AS files
        FROM swarms s JOIN swarm_members m ON m.swarm_id = s.id
        JOIN swarm_forum_posts p ON p.swarm_id = s.id`,
    ).toEqual([{ seq: 0, claims: 0, read: 0, uploads: null, files: null }]);

    yield* sql`INSERT INTO swarm_board_claims
        (swarm_id, number, column_name, statement, author_kind, author_handle, created_at, entered_seq, changed_seq)
        VALUES ('swarm', 1, 'dubious', 'The parser accepts trailing commas.', 'agent', 'ada', '2026-01-02', 1, 1)`;
    yield* sql`INSERT INTO swarm_board_evidence
        (swarm_id, claim_number, ordinal, seq, stance, note, output, author_kind, author_handle, created_at)
        VALUES ('swarm', 1, 1, 2, 'supports', 'The grammar tests.', '12 passed', 'agent', 'ada', '2026-01-02')`;
    yield* sql`INSERT INTO swarm_board_moves
        (swarm_id, claim_number, seq, from_column, to_column, reason, author_kind, author_label, author_session, created_at)
        VALUES ('swarm', 1, 2, 'dubious', 'fact', 'Ran them.', 'user', 'Chrome on macOS', 'session', '2026-01-02')`;
    for (const refused of [
      sql`UPDATE swarm_board_claims SET column_name = 'true'`,
      sql`UPDATE swarm_board_evidence SET stance = 'neutral'`,
      sql`UPDATE swarm_board_moves SET author_kind = 'system'`,
      // Evidence belongs to a claim on this swarm's board.
      sql`UPDATE swarm_board_evidence SET claim_number = 2`,
    ])
      expect(yield* Effect.flip(refused)).toHaveProperty("_tag", "SqlError");

    // Fork migrations rerun after an upstream sync renumbers them.
    yield* SwarmBoard;
    expect(yield* runMigrations()).toEqual([]);
    expect(yield* sql`SELECT COUNT(*) AS moves FROM swarm_board_moves`).toEqual([{ moves: 1 }]);

    // Deleting a claim takes its evidence and history, and deleting the swarm takes the board.
    yield* sql`DELETE FROM swarm_board_claims WHERE swarm_id = 'swarm' AND number = 1`;
    expect(yield* sql`SELECT ordinal FROM swarm_board_evidence`).toEqual([]);
    expect(yield* sql`SELECT seq FROM swarm_board_moves`).toEqual([]);
    yield* sql`INSERT INTO swarm_board_claims
        (swarm_id, number, column_name, statement, author_kind, author_handle, created_at, entered_seq, changed_seq)
        VALUES ('swarm', 2, 'dubious', 'The printer keeps comments.', 'agent', 'ada', '2026-01-03', 3, 3)`;
    yield* sql`DELETE FROM swarms WHERE id = 'swarm'`;
    expect(yield* sql`SELECT number FROM swarm_board_claims`).toEqual([]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
