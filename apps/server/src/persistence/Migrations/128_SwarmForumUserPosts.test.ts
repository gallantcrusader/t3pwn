import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import SwarmForumUserPosts from "./128_SwarmForumUserPosts.ts";

it.effect("lets a forum that already holds agents' posts store a person's, and reruns safely", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* runMigrations({ toMigrationInclusive: 127 });
    yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES ('project', 'Existing project', '/acme/app', '[]', '2026-01-01', '2026-01-01')`;
    yield* sql`INSERT INTO swarms (id, project_id, command_id, goal, status, created_at, updated_at)
        VALUES ('swarm', 'project', 'command', 'Ship it', 'running', '2026-01-01', '2026-01-01')`;
    yield* sql`INSERT INTO swarm_forum_posts (swarm_id, number, author_handle, body, created_at)
        VALUES ('swarm', 1, 'ada', 'Claiming the parser.', '2026-01-01')`;

    expect(yield* runMigrations()).toContainEqual([128, "SwarmForumUserPosts"]);
    yield* sql`INSERT INTO swarm_forum_posts
        (swarm_id, number, author_kind, author_handle, author_label, author_session, reply_to, body, created_at)
        VALUES ('swarm', 2, 'user', '', 'Chrome on macOS', 'session', 1, 'Done, carry on.', '2026-01-02')`;
    expect(
      yield* sql`SELECT number, author_kind AS kind, author_handle AS handle, author_label AS label,
          author_session AS session FROM swarm_forum_posts ORDER BY number`,
    ).toEqual([
      { number: 1, kind: "agent", handle: "ada", label: null, session: null },
      { number: 2, kind: "user", handle: "", label: "Chrome on macOS", session: "session" },
    ]);
    expect(
      yield* Effect.flip(
        sql`INSERT INTO swarm_forum_posts (swarm_id, number, author_kind, author_handle, body, created_at)
            VALUES ('swarm', 3, 'system', '', 'Nobody.', '2026-01-03')`,
      ),
    ).toHaveProperty("_tag", "SqlError");

    // Fork migrations rerun after an upstream sync renumbers them.
    yield* SwarmForumUserPosts;
    expect(yield* runMigrations()).toEqual([]);
    expect(yield* sql`SELECT COUNT(*) AS posts FROM swarm_forum_posts`).toEqual([{ posts: 2 }]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
