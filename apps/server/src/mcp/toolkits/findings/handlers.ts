import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { TurnId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Findings from "../../../findings/FindingsService.ts";
import * as FindingRetest from "../../../findings/FindingRetestService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, resolveProjectId } from "../../threadAccess.ts";
import { FindingsToolkit } from "./tools.ts";

const target = Effect.fn("mcp.findingsTarget")(function* (projectId: ProjectId | undefined) {
  const context = yield* readCaller();
  const resolved = yield* resolveProjectId(context, projectId);
  if (context.caller !== undefined && context.caller.projectId !== resolved)
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Use this thread's project for findings.",
    });
  return { projectId: resolved, caller: context.caller, service: yield* Findings.FindingsService };
});

export const layer = McpToolAccess.toLayer(FindingsToolkit, {
  report_finding: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const { projectId, caller, service } = yield* target(input.projectId);
        return yield* service.create({
          ...input,
          projectId,
          ...(caller !== undefined
            ? {
                threadId: caller.id,
                ...(caller.activeRunId !== null ? { turnId: TurnId.make(caller.activeRunId) } : {}),
              }
            : {}),
        });
      }),
    { linkedCallers: "allowed" },
  ),
  list_findings: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projectId, service } = yield* target(input.projectId);
      return yield* service.list({ ...input, projectId });
    }),
  ),
  get_finding: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projectId, service } = yield* target(input.projectId);
      return yield* service.get({ projectId, id: input.id });
    }),
  ),
  merge_findings: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const { projectId, service } = yield* target(input.projectId);
        return yield* service.merge({ ...input, projectId });
      }),
    { linkedCallers: "allowed" },
  ),
  unmerge_finding: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const { projectId, service } = yield* target(input.projectId);
        return yield* service.unmerge({ projectId, id: input.id });
      }),
    { linkedCallers: "allowed" },
  ),
  update_finding_status: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const { projectId, service } = yield* target(input.projectId);
        return yield* service.updateStatus({ ...input, projectId });
      }),
    { linkedCallers: "allowed" },
  ),
  finding_retest_verdict: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const { projectId } = yield* target(input.projectId);
        const retests = yield* FindingRetest.FindingRetestService;
        return yield* retests.recordVerdict({ ...input, projectId });
      }),
    { linkedCallers: "allowed" },
  ),
});
