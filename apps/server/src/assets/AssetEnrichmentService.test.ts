import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import { AssetEnrichmentService, layerWith, parsePageTitle } from "./AssetEnrichmentService.ts";

const projectId = ProjectId.make("project-enrich");

const layer = layerWith({
  resolveDomain: async () => ["203.0.113.10"],
  probeUrl: async (url) =>
    url.includes("blocked")
      ? { status: 403, contentLength: 12, title: null }
      : { status: 200, contentLength: 128, title: "Portal" },
  checkScope: (_projectId, target) => Effect.succeed(!target.includes("blocked")),
}).pipe(
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  Layer.provide(NodeCrypto.layer),
);

const setup = Effect.gen(function* () {
  yield* runMigrations();
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects
    (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Enrich', '/tmp/enrich', '[]', '2026-01-01', '2026-01-01')`;
  const asset = (id: string, domain: string) => sql`INSERT INTO target_assets
    (id, type, domain, created_at, last_seen, updated_at)
    VALUES (${id}, 'subdomain', ${domain}, '2026-01-01', '2026-01-01', '2026-01-01')`;
  yield* asset("asset-in", "portal.example.com");
  yield* asset("asset-blocked", "blocked.example.com");
  yield* sql`INSERT INTO project_asset_links (project_id, asset_id, first_seen)
    VALUES (${projectId}, 'asset-in', '2026-01-01'), (${projectId}, 'asset-blocked', '2026-01-01')`;
});

describe("AssetEnrichmentService", () => {
  it("extracts a bounded page title", () => {
    expect(parsePageTitle("<html><title>  Portal &amp; Admin </title></html>")).toBe(
      "Portal &amp; Admin",
    );
    expect(parsePageTitle("<html><body>No title</body></html>")).toBe(null);
  });

  it.effect("fills DNS and HTTP metadata for in-scope assets and skips out-of-scope probes", () =>
    Effect.gen(function* () {
      yield* setup;
      const service = yield* AssetEnrichmentService;
      const result = yield* service.enrich({ projectId });
      expect(result).toEqual({ checked: 2, updated: 2, skippedOutOfScope: 1, failed: 0 });
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{
        readonly id: string;
        readonly ip: string | null;
        readonly url: string | null;
        readonly statusCode: number | null;
        readonly contentLength: number | null;
        readonly pageTitle: string | null;
      }>`SELECT id, ip, url, status_code AS "statusCode", content_length AS "contentLength",
          page_title AS "pageTitle" FROM target_assets ORDER BY id`;
      expect(rows).toEqual([
        {
          id: "asset-blocked",
          ip: "203.0.113.10",
          url: null,
          statusCode: null,
          contentLength: null,
          pageTitle: null,
        },
        {
          id: "asset-in",
          ip: "203.0.113.10",
          url: "https://portal.example.com",
          statusCode: 200,
          contentLength: 128,
          pageTitle: "Portal",
        },
      ]);
    }).pipe(Effect.provide(layer)),
  );
});
