import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as TargetAssets from "../../../assets/TargetAssetService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, resolveProjectId } from "../../threadAccess.ts";
import { AssetsToolkit } from "./tools.ts";

const target = Effect.fn("mcp.assetsTarget")(function* (projectId: ProjectId | undefined) {
  const context = yield* readCaller();
  const resolved = yield* resolveProjectId(context, projectId);
  if (context.caller !== undefined && context.caller.projectId !== resolved)
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Use this thread's project for target assets.",
    });
  return { projectId: resolved, service: yield* TargetAssets.TargetAssetService };
});

export const layer = McpToolAccess.toLayer(AssetsToolkit, {
  target_asset_record: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const { projectId, service } = yield* target(input.projectId);
        return yield* service.upsert({ ...input, projectId });
      }),
    { linkedCallers: "allowed" },
  ),
  target_asset_search: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projectId, service } = yield* target(input.projectId);
      return yield* service.list({ ...input, projectId });
    }),
  ),
  list_target_companies: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const service = yield* TargetAssets.TargetAssetService;
      return yield* service.listCompanies();
    }),
  ),
});
