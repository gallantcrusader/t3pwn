import {
  FindingCreateInput,
  FindingError,
  FindingListInput,
  FindingListResult,
  FindingSummary,
  FindingUpdateStatusInput,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ProjectId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { Tool, Toolkit } from "effect/ai";
import * as Findings from "../../../findings/FindingsService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: Schema.Union([FindingError, OrchestratorMcpFailure]),
  failureMode: "return" as const,
  dependencies: [
    Findings.FindingsService,
    ThreadManagement.ThreadManagementService,
    McpInvocationContext.McpInvocationContext,
  ],
};
const target = {
  environmentId: OrchestratorMcpEnvironmentTarget,
  projectId: Schema.optional(ProjectId),
};
export const FindingsToolkit = Toolkit.make(
  Tool.make("report_finding", {
    ...shared,
    description:
      "Record a security finding with source locations, snippets and a suggested fix. Evidence paths are relative to the project root. Starts open for user review. Omit projectId to use this thread's project; this thread and its active turn are linked automatically. Reporting does not verify or fix the issue.",
    parameters: Schema.Struct({
      ...Struct.omit(FindingCreateInput.fields, ["threadId", "turnId"]),
      ...target,
    }),
    success: FindingSummary,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
  Tool.make("list_findings", {
    ...shared,
    description:
      "List a project's finding summaries: unresolved (open, confirmed) first, then highest severity. Omit projectId for this thread's project. Follow nextCursor for more; descriptions and evidence are omitted.",
    parameters: Schema.Struct({ ...FindingListInput.fields, ...target }),
    success: FindingListResult,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, true),
  Tool.make("update_finding_status", {
    ...shared,
    description:
      "Set a finding's review status: open, confirmed, fixed, false-positive or wont-fix. Use open to reopen it. Only mark fixed after checking the fix. Omit projectId for this thread's project.",
    parameters: Schema.Struct({ ...FindingUpdateStatusInput.fields, ...target }),
    success: FindingSummary,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
);
