import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  TargetAsset,
  TargetAssetError,
  TargetAssetListInput,
  TargetAssetListResult,
  TargetAssetUpsertInput,
  TargetCompany,
} from "@t3tools/contracts/targetAsset";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as TargetAssets from "../../../assets/TargetAssetService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";

const shared = {
  failure: Schema.Union([TargetAssetError, OrchestratorMcpFailure]),
  failureMode: "return" as const,
  dependencies: [
    ThreadManagement.ThreadManagementService,
    TargetAssets.TargetAssetService,
    McpInvocationContext.McpInvocationContext,
  ],
};
const target = {
  environmentId: OrchestratorMcpEnvironmentTarget,
  projectId: Schema.optional(ProjectId),
};

export const AssetsToolkit = Toolkit.make(
  Tool.make("target_asset_record", {
    ...shared,
    description:
      "Record or refresh target assets discovered while assessing a project: root domains, subdomains, IPs, mobile apps, services and endpoints. Repeating an asset with the same identity refreshes it instead of adding a duplicate. Omit projectId to use this thread's project.",
    parameters: Schema.Struct({
      ...Struct.omit(TargetAssetUpsertInput.fields, ["projectId"]),
      ...target,
    }),
    success: Schema.Array(TargetAsset),
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
  Tool.make("target_asset_search", {
    ...shared,
    description:
      "List a project's target inventory, newest seen first. Filter by type or a text query. Omit projectId to use this thread's project.",
    parameters: Schema.Struct({
      ...Struct.omit(TargetAssetListInput.fields, ["projectId"]),
      ...target,
    }),
    success: TargetAssetListResult,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, true),
  Tool.make("list_target_companies", {
    ...shared,
    description:
      "List inventory companies. Recorded company scopes are used to attribute assets during discovery.",
    parameters: Schema.Struct({ projectId: Schema.optional(ProjectId) }),
    success: Schema.Array(TargetCompany),
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, true),
);
