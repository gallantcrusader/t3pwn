import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  TrafficBodyInput,
  TrafficBodyResult,
  TrafficError,
  TrafficExchangeDetail,
  TrafficEvidenceSnapshot,
  TrafficKey,
  TrafficListInput,
  TrafficListResult,
  TrafficSnapshotInput,
} from "@t3tools/contracts/traffic";
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as TrafficEvidence from "../../../traffic/TrafficEvidenceService.ts";
import * as TrafficStore from "../../../traffic/TrafficStore.ts";

const shared = {
  failure: Schema.Union([TrafficError, OrchestratorMcpFailure]),
  failureMode: "return" as const,
  dependencies: [
    TrafficStore.TrafficStore,
    TrafficEvidence.TrafficEvidenceService,
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
  ],
};

export const TrafficToolkit = Toolkit.make(
  Tool.make("traffic_search", {
    ...shared,
    description:
      "Search HTTP(S) traffic recorded by the traffic proxy. Host is required; add query text, method, or status to narrow it. Reads captured request/response previews, not full bodies.",
    parameters: Schema.Struct({
      ...Struct.omit(TrafficListInput.fields, ["offset"]),
      host: TrimmedNonEmptyString.check(Schema.isMaxLength(253)),
    }),
    success: TrafficListResult,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, true),
  Tool.make("traffic_get", {
    ...shared,
    description:
      "Read one captured exchange in full: headers, body previews, sizes and hashes. Use traffic_body for the full request or response body, and traffic_snapshot to freeze it as evidence.",
    parameters: Schema.Struct(TrafficKey.fields),
    success: TrafficExchangeDetail,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, true),
  Tool.make("traffic_body", {
    ...shared,
    description:
      "Read a page of a captured request or response body as base64. Start at offset 0 and continue with nextOffset until it is null. Bodies stop at the proxy's capture cap.",
    parameters: Schema.Struct(TrafficBodyInput.fields),
    success: TrafficBodyResult,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, true),
  Tool.make("traffic_snapshot", {
    ...shared,
    description:
      "Freeze a captured exchange into an immutable evidence snapshot. The snapshot survives traffic deletion. Bind it to a finding with findings.traffic.bind or report_finding trafficRefs.",
    parameters: Schema.Struct(TrafficSnapshotInput.fields),
    success: TrafficEvidenceSnapshot,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
);
