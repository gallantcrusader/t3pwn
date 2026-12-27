import {
  LearningRecordInput,
  LearningSearchInput,
  LearningSearchResult,
  LearningLesson,
  SecuritySkillSummary,
} from "@t3tools/contracts/learning";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as LearningService from "../../../learning/LearningService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    LearningService.LearningService,
    ThreadManagement.ThreadManagementService,
    McpInvocationContext.McpInvocationContext,
  ],
};
export const LearningToolkit = Toolkit.make(
  Tool.make("t3_learning_search", {
    ...shared,
    description:
      "Search saved lessons in your calling thread's project. Use focused keywords; inspect cited files and lines before relying on a lesson. beforeId continues a page; at most 50 lessons per page.",
    parameters: Schema.Struct({
      query: LearningSearchInput.fields.query,
      beforeId: LearningSearchInput.fields.beforeId,
      limit: LearningSearchInput.fields.limit,
    }),
    success: LearningSearchResult,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_learning_record", {
    ...shared,
    description:
      "Save one verified reusable lesson in your calling thread's project, attributed to this thread. Cite project-relative source files and inclusive line ranges. Exclude secrets, raw logs and unverified guesses. Each call creates a lesson; do not retry blindly after a lost reply.",
    parameters: Schema.Struct({
      text: LearningRecordInput.fields.text,
      sources: LearningRecordInput.fields.sources,
    }),
    success: LearningLesson,
  })
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_security_skills_list", {
    ...shared,
    description:
      "List enabled built-in security skills for your calling thread's project. Load only the methodology relevant to the current hypothesis.",
    success: Schema.Array(SecuritySkillSummary),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_security_skills_load", {
    ...shared,
    description:
      "Load one enabled project security skill by id. Upstream tool names in its methodology do not imply those tools are available here.",
    parameters: Schema.Struct({ id: Schema.String.check(Schema.isMaxLength(100)) }),
    success: Schema.Struct({ content: Schema.String }),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);
