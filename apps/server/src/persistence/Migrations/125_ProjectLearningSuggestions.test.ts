import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import ProjectLearningSuggestions from "./125_ProjectLearningSuggestions.ts";

const insertProject = (sql: SqlClient.SqlClient) =>
  sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES ('project', 'Existing project', '/acme/app', '[]', '2026-01-01', '2026-01-01')`;
const insertSuggestion = (sql: SqlClient.SqlClient) =>
  sql`INSERT INTO project_learning_suggestions
    (id, project_id, thread_id, run_id, text, sources_json, status, created_at)
    VALUES ('suggestion', 'project', 'thread', 'run', 'Lesson', '[]', 'pending', '2026-01-01')`;

it.effect(
  "adds lesson suggestions to an existing database and cascades hard project deletion",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 124 });
      yield* insertProject(sql);
      yield* sql`INSERT INTO project_learning_lessons (id, project_id, thread_id, text, sources_json, created_at)
        VALUES ('lesson', 'project', 'thread', 'Kept', '[]', '2026-01-01')`;
      expect(yield* runMigrations()).toEqual([[125, "ProjectLearningSuggestions"]]);
      expect(yield* sql`SELECT text FROM project_learning_lessons`).toEqual([{ text: "Kept" }]);
      yield* insertSuggestion(sql);
      yield* sql`INSERT INTO project_learning_settings (project_id, suggest_lessons) VALUES ('project', 1)`;
      yield* sql`INSERT INTO project_learning_suggestion_runs (run_id, project_id, created_at)
        VALUES ('run', 'project', '2026-01-01')`;
      for (const invalid of [
        sql`UPDATE project_learning_suggestions SET status = 'approved' WHERE id = 'suggestion'`,
        sql`UPDATE project_learning_settings SET suggest_lessons = 2 WHERE project_id = 'project'`,
      ]) {
        expect(yield* invalid.pipe(Effect.flip)).toHaveProperty("_tag", "SqlError");
      }
      // The fork renumbers its migrations, so the same one may run over its own tables.
      yield* ProjectLearningSuggestions;
      expect(yield* sql`SELECT id FROM project_learning_suggestions`).toEqual([
        { id: "suggestion" },
      ]);
      yield* sql`DELETE FROM projection_projects WHERE project_id = 'project'`;
      expect(yield* sql`SELECT id FROM project_learning_suggestions`).toEqual([]);
      expect(yield* sql`SELECT project_id FROM project_learning_settings`).toEqual([]);
      expect(yield* sql`SELECT run_id FROM project_learning_suggestion_runs`).toEqual([]);
      expect(yield* runMigrations()).toEqual([]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("keeps suggestions when the migration was recorded under another id", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 123 });
    yield* ProjectLearningSuggestions;
    yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (124, 'ProjectLearningSuggestions')`;
    yield* insertProject(sql);
    yield* insertSuggestion(sql);

    expect(yield* runMigrations()).toEqual([
      [124, "Swarms"],
      [125, "ProjectLearningSuggestions"],
    ]);
    expect(yield* sql`SELECT id FROM project_learning_suggestions`).toEqual([{ id: "suggestion" }]);
    expect(
      yield* sql`SELECT migration_id FROM effect_sql_migrations WHERE name = 'ProjectLearningSuggestions'`,
    ).toEqual([{ migration_id: 125 }]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
