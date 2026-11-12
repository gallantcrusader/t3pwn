import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";

it.effect("adds findings to an existing database and cascades hard project deletion", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* runMigrations({ toMigrationInclusive: 85 });
    yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES ('project', 'Existing project', '/acme/app', '[]', '2026-01-01', '2026-01-01')`;
    expect(yield* runMigrations()).toContainEqual([86, "ProjectFindings"]);
    expect(yield* sql`SELECT title FROM projection_projects WHERE project_id = 'project'`).toEqual([
      { title: "Existing project" },
    ]);
    yield* sql`INSERT INTO project_findings
    (id, project_id, severity, title, status, created_at, description, evidence_json, suggested_fix)
    VALUES ('finding', 'project', 'high', 'Unsafe path', 'open', '2026-01-01', 'Description', '[]', 'Check path')`;
    expect(
      yield* sql`UPDATE project_findings SET status = 'unknown' WHERE id = 'finding'`.pipe(
        Effect.flip,
      ),
    ).toHaveProperty("_tag", "SqlError");
    yield* sql`DELETE FROM projection_projects WHERE project_id = 'project'`;
    expect(yield* sql`SELECT id FROM project_findings`).toEqual([]);
    expect(yield* runMigrations()).toEqual([]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
