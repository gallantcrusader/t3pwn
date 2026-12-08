import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS finding_assets (
      finding_id TEXT NOT NULL REFERENCES project_findings(id) ON DELETE CASCADE,
      asset_id TEXT NOT NULL REFERENCES target_assets(id) ON DELETE CASCADE,
      PRIMARY KEY (finding_id, asset_id)
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_finding_assets_asset ON finding_assets(asset_id)`;
});
