import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as ScopeService from "../../../security/ScopeService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, resolveProjectId, unavailable } from "../../threadAccess.ts";
import { ScopeToolkit } from "./tools.ts";

const project = Effect.fn("scope.project")(function* (projectId: ProjectId | undefined) {
  const context = yield* readCaller();
  if (
    context.caller !== undefined &&
    projectId !== undefined &&
    projectId !== context.caller.projectId
  )
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Use the calling thread's project scope.",
    });
  return yield* resolveProjectId(context, projectId);
});
export const layer = McpToolAccess.toLayer(ScopeToolkit, {
  get_scope: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const id = yield* project(input.projectId);
      return yield* (yield* ScopeService.ScopeService).get(id).pipe(Effect.mapError(unavailable));
    }),
  ),
  check_scope: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const id = yield* project(input.projectId);
      return yield* (yield* ScopeService.ScopeService)
        .check(id, input.target)
        .pipe(Effect.mapError(unavailable));
    }),
  ),
});
