import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import Swarms from "./124_Swarms.ts";

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES ('project', 'Existing project', '/acme/app', '[]', '2026-01-01', '2026-01-01')`;
  yield* sql`INSERT INTO swarms (id, project_id, command_id, goal, status, created_at, updated_at)
    VALUES ('swarm', 'project', 'command', 'Ship it', 'running', '2026-01-01', '2026-01-01')`;
  yield* sql`INSERT INTO swarm_members (swarm_id, handle, thread_id, model_selection_json, ordinal)
    VALUES ('swarm', 'ada', 'thread-ada', '{}', 0)`;
  yield* sql`INSERT INTO swarm_forum_posts (swarm_id, number, author_handle, body, created_at)
    VALUES ('swarm', 1, 'ada', 'Claiming the parser.', '2026-01-01')`;
});

it.effect(
  "adds swarms to an existing database, constrains them and cascades project deletion",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 123 });
      expect(yield* runMigrations()).toContainEqual([124, "Swarms"]);
      yield* seed;
      for (const refused of [
        sql`UPDATE swarms SET status = 'paused' WHERE id = 'swarm'`,
        sql`INSERT INTO swarm_members (swarm_id, handle, thread_id, model_selection_json, ordinal)
        VALUES ('swarm', 'ada', 'thread-other', '{}', 1)`,
        sql`INSERT INTO swarm_members (swarm_id, handle, thread_id, model_selection_json, ordinal)
        VALUES ('swarm', 'bo', 'thread-ada', '{}', 1)`,
        sql`INSERT INTO swarm_forum_posts (swarm_id, number, author_handle, body, created_at)
        VALUES ('swarm', 1, 'ada', 'Again.', '2026-01-01')`,
        sql`INSERT INTO swarm_forum_posts (swarm_id, number, author_handle, reply_to, body, created_at)
        VALUES ('swarm', 2, 'ada', 9, 'To nobody.', '2026-01-01')`,
      ])
        expect(yield* Effect.flip(refused)).toHaveProperty("_tag", "SqlError");
      expect(
        yield* sql`SELECT last_read_number AS "lastRead", wake_run_id AS "wake" FROM swarm_members`,
      ).toEqual([{ lastRead: 0, wake: null }]);
      yield* sql`DELETE FROM projection_projects WHERE project_id = 'project'`;
      expect(yield* sql`SELECT id FROM swarms`).toEqual([]);
      expect(yield* sql`SELECT handle FROM swarm_members`).toEqual([]);
      expect(yield* sql`SELECT number FROM swarm_forum_posts`).toEqual([]);
      expect(yield* runMigrations()).toEqual([]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("keeps a swarm recorded under an id that upstream later took", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* runMigrations({ toMigrationInclusive: 98 });
    yield* Swarms;
    yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (99, 'Swarms')`;
    yield* seed;
    const executed = yield* runMigrations();
    expect(executed.map(([id]) => id)).toContain(99);
    expect(executed).toContainEqual([124, "Swarms"]);
    expect(yield* sql`SELECT number FROM swarm_forum_posts`).toEqual([{ number: 1 }]);
    expect(
      yield* sql`SELECT migration_id FROM effect_sql_migrations WHERE name = 'Swarms'`,
    ).toEqual([{ migration_id: 124 }]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
