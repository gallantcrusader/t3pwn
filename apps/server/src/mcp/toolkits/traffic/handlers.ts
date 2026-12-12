import * as Effect from "effect/Effect";

import * as McpToolAccess from "../../McpToolAccess.ts";
import * as TrafficEvidence from "../../../traffic/TrafficEvidenceService.ts";
import * as TrafficStore from "../../../traffic/TrafficStore.ts";
import { TrafficToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(TrafficToolkit, {
  traffic_search: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const store = yield* TrafficStore.TrafficStore;
      return yield* store.list(input);
    }),
  ),
  traffic_get: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const store = yield* TrafficStore.TrafficStore;
      return yield* store.get(input);
    }),
  ),
  traffic_body: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const store = yield* TrafficStore.TrafficStore;
      return yield* store.body(input);
    }),
  ),
  traffic_snapshot: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const evidence = yield* TrafficEvidence.TrafficEvidenceService;
      return yield* evidence.snapshot(input.exchangeId);
    }),
  ),
});
