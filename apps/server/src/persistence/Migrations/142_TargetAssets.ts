import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS target_companies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      nkey TEXT NOT NULL UNIQUE,
      logo TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS target_assets (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK (type IN (
        'root_domain', 'subdomain', 'ip', 'app', 'service', 'endpoint'
      )),
      company_id TEXT REFERENCES target_companies(id) ON DELETE SET NULL,
      company_source TEXT NOT NULL DEFAULT 'explicit' CHECK (company_source IN ('explicit', 'scope')),
      domain TEXT,
      root_domain TEXT,
      ip TEXT,
      c_segment TEXT,
      port INTEGER CHECK (port BETWEEN 1 AND 65535),
      ip_bin BLOB,
      segment_start BLOB,
      segment_end BLOB,
      icp TEXT,
      bound_domains_json TEXT NOT NULL DEFAULT '[]',
      open_ports_json TEXT NOT NULL DEFAULT '[]',
      record_type TEXT,
      record_value_json TEXT NOT NULL DEFAULT '[]',
      bundle_id TEXT,
      app_name TEXT,
      category TEXT,
      app_description TEXT,
      url TEXT,
      service_type TEXT CHECK (service_type IN ('http', 'other')),
      service_name TEXT,
      favicon_mmh3 TEXT,
      status_code INTEGER,
      content_length INTEGER,
      page_title TEXT,
      technologies_json TEXT NOT NULL DEFAULT '[]',
      auth_json TEXT NOT NULL DEFAULT '[]',
      method TEXT,
      params_json TEXT NOT NULL DEFAULT '[]',
      extra_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_target_asset_root_domain
    ON target_assets(domain) WHERE type = 'root_domain'`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_target_asset_ip
    ON target_assets(ip) WHERE type = 'ip'`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_target_asset_subdomain
    ON target_assets(domain, COALESCE(record_type, '')) WHERE type = 'subdomain'`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_target_asset_app_bundle
    ON target_assets(bundle_id) WHERE type = 'app' AND bundle_id IS NOT NULL`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_target_asset_app_name
    ON target_assets(app_name) WHERE type = 'app' AND bundle_id IS NULL`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_target_asset_service_http
    ON target_assets(url) WHERE type = 'service' AND service_type = 'http'`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_target_asset_service_other
    ON target_assets(COALESCE(domain, ''), COALESCE(ip, ''), port, service_name)
    WHERE type = 'service' AND service_type = 'other'`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_target_asset_endpoint
    ON target_assets(url, method) WHERE type = 'endpoint'`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_target_assets_company
    ON target_assets(company_id) WHERE company_id IS NOT NULL`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_target_assets_type
    ON target_assets(type, last_seen DESC)`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_target_assets_domain
    ON target_assets(domain) WHERE domain IS NOT NULL`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_target_assets_ip
    ON target_assets(ip) WHERE ip IS NOT NULL`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_target_assets_last_seen
    ON target_assets(last_seen DESC)`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS company_scope_rules (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES target_companies(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('domain', 'ip', 'cidr', 'icp', 'keyword')),
      value TEXT NOT NULL,
      raw TEXT NOT NULL,
      net_start BLOB,
      net_end BLOB,
      reason TEXT,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_company_scope_company ON company_scope_rules(company_id)`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_company_scope_rule
    ON company_scope_rules(company_id, kind, value)`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS project_asset_links (
      project_id TEXT NOT NULL REFERENCES projection_projects(project_id) ON DELETE CASCADE,
      asset_id TEXT NOT NULL REFERENCES target_assets(id) ON DELETE CASCADE,
      first_seen TEXT NOT NULL,
      PRIMARY KEY (project_id, asset_id)
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_project_asset_links_asset ON project_asset_links(asset_id)`;
});
