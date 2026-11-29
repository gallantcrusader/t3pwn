import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import ProjectFindingMerges from "./141_ProjectFindingMerges.ts";
import FindingWorkflowRuns from "./142_FindingWorkflowRuns.ts";

const insertFinding = Effect.fn("test.insertFinding")(function* (
  id: string,
  extra: { readonly threadId?: string; readonly key?: string; readonly mergedInto?: string } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO project_findings
    (id, project_id, thread_id, severity, title, status, created_at, description, evidence_json,
      suggested_fix, idempotency_key, merged_into)
    VALUES (${id}, 'project', ${extra.threadId ?? null}, 'high', 'Unsafe path', 'open', '2026-01-01',
      'Description', '[]', 'Check path', ${extra.key ?? null}, ${extra.mergedInto ?? null})`;
});

it.effect(
  "adds merge and workflow-run storage to a database that already holds findings, and reruns safely",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 123 });
      yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES ('project', 'Existing project', '/acme/app', '[]', '2026-01-01', '2026-01-01')`;
      yield* sql`INSERT INTO project_findings
        (id, project_id, severity, title, status, created_at, description, evidence_json, suggested_fix)
        VALUES ('existing', 'project', 'high', 'Unsafe path', 'open', '2026-01-01', 'Description', '[]', 'Check path')`;

      const executed = yield* runMigrations();
      expect(executed).toContainEqual([141, "ProjectFindingMerges"]);
      expect(executed).toContainEqual([142, "FindingWorkflowRuns"]);
      expect(
        yield* sql`SELECT merged_into, idempotency_key FROM project_findings WHERE id = 'existing'`,
      ).toEqual([{ merged_into: null, idempotency_key: null }]);
      // Fork migrations rerun after an upstream sync renumbers them.
      yield* ProjectFindingMerges;
      yield* FindingWorkflowRuns;
      expect(yield* runMigrations()).toEqual([]);

      // A key is unique per reporting thread; reports without a thread share the project's scope.
      yield* insertFinding("keyed", { threadId: "thread", key: "retry" });
      yield* insertFinding("other-thread", { threadId: "other", key: "retry" });
      yield* insertFinding("threadless", { key: "retry" });
      yield* insertFinding("unkeyed");
      for (const duplicate of [{ threadId: "thread", key: "retry" }, { key: "retry" }])
        expect(yield* insertFinding("again", duplicate).pipe(Effect.flip)).toHaveProperty(
          "_tag",
          "SqlError",
        );

      yield* insertFinding("duplicate", { mergedInto: "keyed" });
      yield* sql`INSERT INTO finding_workflow_runs (finding_id, thread_id, template_id, started_at)
        VALUES ('keyed', 'gone-thread', 'fix-candidate', '2026-01-02'),
          ('duplicate', 'gone-thread', 'fix-candidate', '2026-01-02')`;
      yield* sql`DELETE FROM project_findings WHERE id = 'keyed'`;
      expect(yield* sql`SELECT merged_into FROM project_findings WHERE id = 'duplicate'`).toEqual([
        { merged_into: null },
      ]);
      expect(yield* sql`SELECT finding_id FROM finding_workflow_runs`).toEqual([
        { finding_id: "duplicate" },
      ]);
      yield* sql`DELETE FROM projection_projects WHERE project_id = 'project'`;
      expect(yield* sql`SELECT finding_id FROM finding_workflow_runs`).toEqual([]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("keeps merges and run links when the fork migrations were recorded under other ids", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 123 });
    yield* ProjectFindingMerges;
    yield* FindingWorkflowRuns;
    yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES
      (124, 'ProjectFindingMerges'), (125, 'FindingWorkflowRuns')`;
    yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES ('project', 'Existing project', '/acme/app', '[]', '2026-01-01', '2026-01-01')`;
    yield* insertFinding("primary");
    yield* insertFinding("duplicate", { mergedInto: "primary", key: "retry" });
    yield* sql`INSERT INTO finding_workflow_runs (finding_id, thread_id, template_id, base_commit, started_at)
      VALUES ('primary', 'thread', 'fix-candidate', 'abc123', '2026-01-02')`;

    const executed = yield* runMigrations();

    expect(executed).toContainEqual([141, "ProjectFindingMerges"]);
    expect(executed).toContainEqual([142, "FindingWorkflowRuns"]);
    expect(
      yield* sql`SELECT migration_id FROM effect_sql_migrations
        WHERE name IN ('ProjectFindingMerges', 'FindingWorkflowRuns') ORDER BY migration_id`,
    ).toEqual([{ migration_id: 141 }, { migration_id: 142 }]);
    expect(
      yield* sql`SELECT merged_into, idempotency_key FROM project_findings WHERE id = 'duplicate'`,
    ).toEqual([{ merged_into: "primary", idempotency_key: "retry" }]);
    expect(yield* sql`SELECT thread_id, base_commit FROM finding_workflow_runs`).toEqual([
      { thread_id: "thread", base_commit: "abc123" },
    ]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
