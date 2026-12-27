import {
  Finding,
  FindingCreateInput,
  FindingError,
  FindingKey,
  FindingListInput,
  FindingListResult,
  FindingMergeInput,
  FindingSummary,
  FindingUpdateStatusInput,
} from "@t3tools/contracts/finding";
import {
  FindingDeliveryError,
  FindingRetestVerdictInput,
  FindingRetestVerdictResult,
} from "@t3tools/contracts/findingDelivery";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Findings from "../../../findings/FindingsService.ts";
import * as FindingRetest from "../../../findings/FindingRetestService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: Schema.Union([FindingError, FindingDeliveryError, OrchestratorMcpFailure]),
  failureMode: "return" as const,
  dependencies: [
    Findings.FindingsService,
    FindingRetest.FindingRetestService,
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
      "Record a security finding with source locations, snippets, a suggested fix and optional target asset IDs. Evidence paths are relative to the project root. Pass trafficRefs (captured exchange ids) to freeze and bind request/response evidence. Starts open for user review. Omit projectId to use this thread's project; this thread and its active turn are linked automatically. Reporting does not verify or fix the issue. Set idempotencyKey to a name for this report: repeating it from this thread returns the first finding instead of adding another.",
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
      "List a project's finding summaries: unresolved (open, confirmed) first, then highest severity. Filter by severity, status or target asset. Omit projectId for this thread's project. Follow nextCursor for more; descriptions and evidence are omitted (use get_finding). Merged duplicates are left out and counted in duplicateCount.",
    parameters: Schema.Struct({ ...FindingListInput.fields, ...target }),
    success: FindingListResult,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, true),
  Tool.make("get_finding", {
    ...shared,
    description:
      "Read one finding in full: description, evidence, suggested fix, the duplicate reports merged into it and the workflow runs started from it. Read both findings before merging them. Omit projectId for this thread's project.",
    parameters: Schema.Struct({ ...FindingKey.fields, ...target }),
    success: Finding,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, true),
  Tool.make("merge_findings", {
    ...shared,
    description:
      "Merge reports of the same issue: `id` stays in the list and `duplicateIds` fold into it, each keeping its evidence, thread and report time. Only merge findings with the same root cause at the same place. unmerge_finding reverses it. Omit projectId for this thread's project.",
    parameters: Schema.Struct({ ...FindingMergeInput.fields, ...target }),
    success: FindingSummary,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
  Tool.make("unmerge_finding", {
    ...shared,
    description:
      "Make a merged duplicate report (`id`) a finding of its own again. Omit projectId for this thread's project.",
    parameters: Schema.Struct({ ...FindingKey.fields, ...target }),
    success: FindingSummary,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
  Tool.make("update_finding_status", {
    ...shared,
    description:
      "Set a finding's review status: open, confirmed, fixed, false-positive or wont-fix. Use open to reopen it. Only mark fixed after checking the fix. Omit projectId for this thread's project.",
    parameters: Schema.Struct({ ...FindingUpdateStatusInput.fields, ...target }),
    success: FindingSummary,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
  Tool.make("finding_retest_verdict", {
    ...shared,
    description:
      "Record the verdict for a finding retest thread: fixed, not-fixed or inconclusive. A fixed verdict marks the finding fixed once the retest run completed. Repeating the same verdict is harmless; a different verdict conflicts. Omit projectId for this thread's project.",
    parameters: Schema.Struct({
      ...Struct.omit(FindingRetestVerdictInput.fields, ["projectId"]),
      ...target,
    }),
    success: FindingRetestVerdictResult,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
);
