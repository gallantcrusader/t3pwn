import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import { TrafficStore, layer as trafficStoreLayer } from "./TrafficStore.ts";
import { TrafficWriter, type TrafficFlow } from "./TrafficWriter.ts";

const flow = (overrides: Partial<TrafficFlow> = {}): TrafficFlow => ({
  ts: 1_700_000_000_000,
  host: "lab.example.test",
  port: 443,
  scheme: "https",
  method: "GET",
  url: "https://lab.example.test/a?token=secret",
  status: 200,
  contentType: "text/plain",
  reqHead: "GET /a HTTP/1.1\r\nHost: lab.example.test\r\n\r\n",
  respHead: "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\n",
  reqBody: Buffer.from(""),
  respBody: Buffer.from("hello"),
  durationMs: 4,
  ...overrides,
});

const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "t3-traffic-store-" });
const services = Layer.merge(trafficStoreLayer.pipe(Layer.provide(configLayer)), configLayer).pipe(
  Layer.provide(NodeServices.layer),
);

const seed = (flows: ReadonlyArray<TrafficFlow>) =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const writer = new TrafficWriter(config.trafficDbPath, config.trafficBlobsDir);
    writer.open();
    try {
      for (const entry of flows) writer.record(entry);
    } finally {
      writer.close();
    }
  });

describe("TrafficStore", () => {
  it.effect("lists, searches, and reads an exchange", () =>
    Effect.gen(function* () {
      yield* seed([
        flow({ respBody: Buffer.from("secret marker") }),
        flow({ host: "other.example.test", url: "https://other.example.test/b", ts: 2 }),
      ]);
      const store = yield* TrafficStore;

      const listed = yield* store.list({ host: "lab.example.test" });
      expect(listed.total).toBe(1);
      expect(listed.exchanges[0]?.urlTemplate).toBe("https://lab.example.test/a");

      const searched = yield* store.list({ query: "secret" });
      expect(searched.total).toBe(1);
      expect(searched.exchanges[0]?.host).toBe("lab.example.test");

      const detail = yield* store.get({ id: listed.exchanges[0]!.id });
      expect(detail.respBodyPreview).toBe("secret marker");
      expect(detail.reqBodyHash).toBeNull();

      const hosts = yield* store.hosts();
      expect(hosts.total).toBe(2);
      expect(hosts.hosts.map((entry) => entry.host)).toEqual([
        "lab.example.test",
        "other.example.test",
      ]);
    }).pipe(Effect.provide(services)),
  );

  it.effect("spills large bodies and pages them", () =>
    Effect.gen(function* () {
      const body = Buffer.alloc(300 * 1024, 0x61);
      yield* seed([flow({ respBody: body })]);
      const store = yield* TrafficStore;
      const listed = yield* store.list({});
      const detail = yield* store.get({ id: listed.exchanges[0]!.id });
      expect(detail.respBodyHash).not.toBeNull();
      expect(detail.respBodyLen).toBe(body.length);

      const first = yield* store.body({
        id: listed.exchanges[0]!.id,
        side: "response",
        offset: 0,
        length: 1024,
      });
      expect(first.total).toBe(body.length);
      expect(Buffer.from(first.dataBase64, "base64")).toEqual(body.subarray(0, 1024));
      expect(first.nextOffset).toBe(1024);

      const last = yield* store.body({
        id: listed.exchanges[0]!.id,
        side: "response",
        offset: body.length - 10,
        length: 1024,
      });
      expect(Buffer.from(last.dataBase64, "base64")).toEqual(body.subarray(body.length - 10));
      expect(last.nextOffset).toBeNull();
    }).pipe(Effect.provide(services)),
  );

  it.effect("deletes a host, clears all traffic and reclaims blobs", () =>
    Effect.gen(function* () {
      yield* seed([
        flow({ respBody: Buffer.alloc(300 * 1024, 0x62) }),
        flow({ host: "other.example.test", url: "https://other.example.test/b" }),
      ]);
      const store = yield* TrafficStore;

      const removed = yield* store.deleteHost({ host: "lab.example.test" });
      expect(removed.deleted).toBe(1);
      expect(removed.reclaimedBytes).toBeGreaterThan(300 * 1024);
      expect((yield* store.list({})).total).toBe(1);

      const compacted = yield* store.compact();
      expect(compacted.blobsDeleted).toBeGreaterThanOrEqual(0);
      expect(compacted.vacuumed).toBe(true);

      const cleared = yield* store.deleteAll();
      expect(cleared.deleted).toBe(1);
      expect((yield* store.list({})).total).toBe(0);
      expect((yield* store.stats()).exchanges).toBe(0);
    }).pipe(Effect.provide(services)),
  );
});
