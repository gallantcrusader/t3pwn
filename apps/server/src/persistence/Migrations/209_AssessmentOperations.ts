import { ASSESSMENT_BUILTIN_TEMPLATES } from "@t3tools/contracts/assessmentOperations";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const tagsJson = (tags: ReadonlyArray<string>): string => JSON.stringify(tags);

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const existing = yield* sql<{ readonly name: string }>`PRAGMA table_info(assessments)`;
  const columns: ReadonlyArray<readonly [string, string]> = [
    [
      "category",
      "TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('web', 'api', 'network', 'cloud', 'mobile', 'other'))",
    ],
    ["tags_json", "TEXT NOT NULL DEFAULT '[]'"],
    ["planner_fallback_json", "TEXT NOT NULL DEFAULT '[]'"],
    ["worker_fallback_json", "TEXT NOT NULL DEFAULT '[]'"],
    ["archived_at", "TEXT"],
  ];
  for (const [name, definition] of columns) {
    if (!existing.some((column) => column.name === name)) {
      yield* sql.unsafe(`ALTER TABLE assessments ADD COLUMN ${name} ${definition}`);
    }
  }

  yield* sql`
    CREATE TABLE IF NOT EXISTS assessment_templates (
      id TEXT PRIMARY KEY,
      project_id TEXT REFERENCES projection_projects(project_id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL CHECK (category IN ('web', 'api', 'network', 'cloud', 'mobile', 'other')),
      goal_template TEXT NOT NULL DEFAULT '',
      default_worker_slots INTEGER NOT NULL DEFAULT 3,
      default_tags_json TEXT NOT NULL DEFAULT '[]',
      builtin INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_assessment_templates_project
    ON assessment_templates(project_id, name)`;

  const seededAt = "2026-12-14T00:00:00.000Z";
  for (const template of ASSESSMENT_BUILTIN_TEMPLATES) {
    yield* sql`INSERT INTO assessment_templates (
        id, project_id, name, description, category, goal_template, default_worker_slots,
        default_tags_json, builtin, created_at, updated_at
      ) VALUES (
        ${template.id}, NULL, ${template.name}, ${template.description}, ${template.category},
        ${template.goalTemplate}, ${template.defaultWorkerSlots}, ${tagsJson(template.defaultTags)}, 1,
        ${seededAt}, ${seededAt}
      ) ON CONFLICT(id) DO NOTHING`;
  }

  yield* sql`
    CREATE TABLE IF NOT EXISTS assessment_prompt_versions (
      assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('planner', 'worker')),
      version INTEGER NOT NULL CHECK (version >= 1),
      override_text TEXT NOT NULL CHECK (length(override_text) <= 32000),
      created_at TEXT NOT NULL,
      PRIMARY KEY (assessment_id, kind, version)
    )
  `;

  // The notification outbox row commits with the status change on every path that finishes an
  // assessment (engine settle, deadline, operator stop), so no caller can forget it.
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS trg_assessments_finished_notification
    AFTER UPDATE OF status ON assessments
    WHEN NEW.status IN ('done', 'timeout', 'stopped', 'failed')
      AND OLD.status NOT IN ('done', 'timeout', 'stopped', 'failed')
      AND NEW.deleted_at IS NULL
    BEGIN
      INSERT INTO notification_events
        (id, project_id, assessment_id, finding_id, type, severity, snapshot_json, created_at)
      VALUES (
        lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2)
          || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2)
          || '-' || hex(randomblob(6))),
        NEW.project_id, NEW.id, NULL, 'assessment.finished', NULL,
        json_object('title', NEW.title, 'severity', NULL, 'status', NULL,
          'assessmentStatus', NEW.status, 'assetIds', json('[]')),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      );
    END
  `;
});
