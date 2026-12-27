import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS assessments (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projection_projects(project_id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      goal TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'created' CHECK (status IN (
        'created', 'queued', 'running', 'paused', 'settling', 'done', 'timeout', 'stopped', 'failed', 'deleted'
      )),
      paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
      priority INTEGER NOT NULL DEFAULT 0,
      coverage_enabled INTEGER NOT NULL DEFAULT 1 CHECK (coverage_enabled IN (0, 1)),
      planner_round INTEGER NOT NULL DEFAULT 0,
      worker_slots INTEGER NOT NULL DEFAULT 3,
      planner_thread_id TEXT,
      control_thread_id TEXT,
      deadline_at TEXT,
      first_run_at TEXT,
      completed_at TEXT,
      deleted_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_assessments_project
    ON assessments(project_id, created_at DESC) WHERE deleted_at IS NULL`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_assessments_status
    ON assessments(status) WHERE deleted_at IS NULL`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS assessment_targets (
      id TEXT PRIMARY KEY,
      assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN (
        'company', 'root_domain', 'subdomain', 'ip', 'cidr', 'icp', 'keyword', 'asset'
      )),
      value TEXT NOT NULL,
      asset_id TEXT REFERENCES target_assets(id) ON DELETE SET NULL,
      source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('auto', 'agent', 'manual')),
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_assessment_target
    ON assessment_targets(assessment_id, kind, value)`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_assessment_targets_asset
    ON assessment_targets(asset_id) WHERE asset_id IS NOT NULL`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS assessment_assets (
      assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
      asset_id TEXT NOT NULL REFERENCES target_assets(id) ON DELETE CASCADE,
      source TEXT NOT NULL DEFAULT 'agent' CHECK (source IN ('auto', 'agent', 'manual')),
      source_node_id TEXT,
      PRIMARY KEY (assessment_id, asset_id)
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_assessment_assets_asset
    ON assessment_assets(asset_id)`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS assessment_nodes (
      id TEXT PRIMARY KEY,
      assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN (
        'goal', 'intent', 'fact', 'finding', 'hint', 'digest'
      )),
      state TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      priority INTEGER NOT NULL DEFAULT 5,
      inherited_from_assessment_id TEXT,
      source_node_id TEXT,
      thread_id TEXT,
      run_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_assessment_nodes_kind
    ON assessment_nodes(assessment_id, kind, state)`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_assessment_nodes_frontier
    ON assessment_nodes(assessment_id, priority DESC, id ASC) WHERE kind = 'intent' AND state = 'open'`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS assessment_edges (
      assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
      src_id TEXT NOT NULL REFERENCES assessment_nodes(id) ON DELETE CASCADE,
      rel TEXT NOT NULL CHECK (rel IN ('spawns', 'derived_from', 'yields', 'proves', 'covers')),
      dst_id TEXT NOT NULL REFERENCES assessment_nodes(id) ON DELETE CASCADE,
      PRIMARY KEY (assessment_id, src_id, rel, dst_id)
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_assessment_edges_dst
    ON assessment_edges(dst_id, rel)`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS assessment_anchors (
      node_id TEXT NOT NULL REFERENCES assessment_nodes(id) ON DELETE CASCADE,
      asset_id TEXT NOT NULL REFERENCES target_assets(id) ON DELETE CASCADE,
      PRIMARY KEY (node_id, asset_id)
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_assessment_anchors_asset ON assessment_anchors(asset_id)`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS assessment_activity (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
      node_id TEXT,
      intent_id TEXT,
      thread_id TEXT,
      run_id TEXT,
      type TEXT NOT NULL,
      worker TEXT NOT NULL DEFAULT '',
      main_seg INTEGER NOT NULL DEFAULT 0,
      detail_json TEXT,
      usage_json TEXT,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_assessment_activity_assessment
    ON assessment_activity(assessment_id, id DESC)`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_assessment_activity_intent
    ON assessment_activity(intent_id, id) WHERE intent_id IS NOT NULL`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS assessment_todos (
      assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      text TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'in_progress', 'completed')),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (assessment_id, position)
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS assessment_constraints (
      id TEXT PRIMARY KEY,
      assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('allow', 'deny')),
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS assessment_runs (
      id TEXT PRIMARY KEY,
      assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
      intent_id TEXT REFERENCES assessment_nodes(id) ON DELETE SET NULL,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      status TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      error TEXT
    )
  `;
});
