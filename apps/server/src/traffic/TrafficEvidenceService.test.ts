import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { FindingId } from "@t3tools/contracts/finding";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { TrafficExchangeId } from "@t3tools/contracts/traffic";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import { TrafficEvidenceService, layer as evidenceLayer } from "./TrafficEvidenceService.ts";
import { layer as trafficStoreLayer } from "./TrafficStore.ts";
import { TrafficWriter } from "./TrafficWriter.ts";

const projectId = ProjectId.make("project-evidence");
const findingId = FindingId.make("finding-evidence");
const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "t3-traffic-evidence-" });
const mainDb = NodeSqliteClient.layer({ filename: ":memory:" });
const storeLayer = trafficStoreLayer.pipe(Layer.provide(configLayer));
const services = Layer.mergeAll(
  mainDb,
  configLayer,
  storeLayer,
  evidenceLayer.pipe(
    Layer.provide(Layer.mergeAll(mainDb, storeLayer, configLayer, NodeCrypto.layer)),
  ),
).pipe(Layer.provide(NodeServices.layer), Layer.provide(NodeCrypto.layer));

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  yield* sql`INSERT INTO projection_projects
    (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Evidence', '/tmp/evidence', '{}',
      '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`;
  yield* sql`INSERT INTO project_findings
    (id, project_id, severity, title, status, created_at, description, evidence_json, suggested_fix)
    VALUES (${findingId}, ${projectId}, 'high', 'Reflected marker', 'open',
      '2026-01-01T00:00:00.000Z', 'A marker was reflected.', '[]', 'Encode it.')`;
});

const record = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const writer = new TrafficWriter(config.trafficDbPath, config.trafficBlobsDir);
  writer.open();
  let id: number | null = null;
  try {
    id = writer.record({
      ts: 1_700_000_000_000,
      host: "lab.example.test",
      port: 443,
      scheme: "https",
      method: "GET",
      url: "https://lab.example.test/reflect?q=<marker>",
      status: 200,
      contentType: "text/plain",
      reqHead: "GET /reflect?q=<marker> HTTP/1.1\\r\\nHost: lab.example.test\\r\\n\\r\\n",
      respHead: "HTTP/1.1 200 OK\\r\\nContent-Type: text/plain\\r\\n\\r\\n",
      reqBody: Buffer.from(""),
      respBody: Buffer.from("marker"),
      durationMs: 3,
    });
  } finally {
    writer.close();
  }
  if (id === null) return yield* Effect.die("record failed");
  return TrafficExchangeId.make(id);
});

describe("TrafficEvidenceService", () => {
  it.effect("freezes an exchange, binds it to a finding and serves its body", () =>
    Effect.gen(function* () {
      yield* seed;
      const exchangeId = yield* record;
      const evidence = yield* TrafficEvidenceService;

      const snapshot = yield* evidence.snapshot(exchangeId);
      expect(snapshot.sourceTrafficId).toBe(exchangeId);
      expect(snapshot.reqHash.length).toBeGreaterThan(0);
      expect(snapshot.respBodyPreview).toBe("marker");

      const repeated = yield* evidence.snapshot(exchangeId);
      expect(repeated.id).toBe(snapshot.id);

      const empty = yield* evidence.listForFinding({ projectId, id: findingId });
      expect(empty).toHaveLength(0);

      const binding = yield* evidence.bind({
        projectId,
        id: findingId,
        exchangeId,
        role: "exploit",
        note: "Reflected marker",
      });
      expect(binding.role).toBe("exploit");
      expect(binding.note).toBe("Reflected marker");
      expect(binding.snapshot.id).toBe(snapshot.id);

      const listed = yield* evidence.listForFinding({ projectId, id: findingId });
      expect(listed).toHaveLength(1);
      expect(listed[0]?.snapshot.id).toBe(snapshot.id);

      const body = yield* evidence.body({
        snapshotId: snapshot.id,
        side: "response",
        offset: 0,
        length: 1024,
      });
      expect(Buffer.from(body.dataBase64, "base64").toString()).toBe("marker");
      expect(body.nextOffset).toBeNull();

      yield* evidence.remove({ projectId, id: findingId, bindingId: binding.id });
      expect(yield* evidence.listForFinding({ projectId, id: findingId })).toHaveLength(0);
    }).pipe(Effect.provide(services)),
  );
});
