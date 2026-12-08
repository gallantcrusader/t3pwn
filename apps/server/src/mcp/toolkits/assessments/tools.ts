import {
  Assessment,
  AssessmentControlInput,
  AssessmentCoverage,
  AssessmentTarget,
  AssessmentTargetAddInput,
  AssessmentCreateInput,
  AssessmentError,
  AssessmentFactInput,
  AssessmentGoalInput,
  AssessmentIntentInput,
  AssessmentKey,
  AssessmentListInput,
  AssessmentListResult,
  AssessmentNodeSummary,
  AssessmentOverview,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ProjectId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { Tool, Toolkit } from "effect/ai";
import * as Assessments from "../../../assessments/AssessmentService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";

const shared = {
  failure: Schema.Union([AssessmentError, OrchestratorMcpFailure]),
  failureMode: "return" as const,
  dependencies: [
    ThreadManagement.ThreadManagementService,
    Assessments.AssessmentService,
    McpInvocationContext.McpInvocationContext,
  ],
};
const target = {
  environmentId: OrchestratorMcpEnvironmentTarget,
  projectId: Schema.optional(ProjectId),
};

export const AssessmentsToolkit = Toolkit.make(
  Tool.make("create_assessment", {
    ...shared,
    description:
      "Create an assessment for a project: the persistent goal and graph that organize a pentest across many threads. Omit projectId to use this thread's project. Add goals, intents and facts after creating it.",
    parameters: Schema.Struct({
      ...Struct.omit(AssessmentCreateInput.fields, ["projectId"]),
      ...target,
    }),
    success: Assessment,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
  Tool.make("list_assessments", {
    ...shared,
    description:
      "List a project's assessments, newest first. Omit projectId to use this thread's project.",
    parameters: Schema.Struct({
      ...Struct.omit(AssessmentListInput.fields, ["projectId"]),
      ...target,
    }),
    success: AssessmentListResult,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, true),
  Tool.make("assessment_target_add", {
    ...shared,
    description:
      "Declare targets for an assessment: domains, IPs, CIDRs, keywords or discovered assets. Targets must fall inside the project's engagement scope. Discovered assets are targeted automatically when recorded with the assessment.",
    parameters: Schema.Struct(AssessmentTargetAddInput.fields),
    success: Schema.Array(AssessmentTarget),
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
  Tool.make("assessment_target_list", {
    ...shared,
    description:
      "List an assessment's declared and automatically discovered targets, with each target's source.",
    parameters: Schema.Struct(AssessmentKey.fields),
    success: Schema.Array(AssessmentTarget),
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, true),
  Tool.make("assessment_coverage", {
    ...shared,
    description:
      "Read an assessment's coverage summary: declared targets, which have discovered assets, and the facts and findings linked to them. Use this to spot uncovered targets.",
    parameters: Schema.Struct(AssessmentKey.fields),
    success: AssessmentCoverage,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, true),
  Tool.make("assessment_overview", {
    ...shared,
    description:
      "Read an assessment's goal, open and running intents, recent facts and findings. Use this before planning more work or answering questions about progress.",
    parameters: Schema.Struct(AssessmentKey.fields),
    success: AssessmentOverview,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, true),
  Tool.make("assessment_goal_add", {
    ...shared,
    description:
      "Add goals to an assessment. Goals describe the outcomes to prove; intents are the concrete checks that produce evidence.",
    parameters: Schema.Struct(AssessmentGoalInput.fields),
    success: Schema.Array(AssessmentNodeSummary),
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
  Tool.make("assessment_intent_add", {
    ...shared,
    description:
      "Add exploration intents to an assessment: concrete checks or leads to test. Give each a clear summary and optionally anchor it to assets.",
    parameters: Schema.Struct(AssessmentIntentInput.fields),
    success: Schema.Array(AssessmentNodeSummary),
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
  Tool.make("assessment_fact_record", {
    ...shared,
    description:
      "Record a fact confirmed by an intent. Facts are evidence the assessment keeps; record only what was observed, and link the intent and assets it came from.",
    parameters: Schema.Struct(AssessmentFactInput.fields),
    success: AssessmentNodeSummary,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
  Tool.make("control_assessment", {
    ...shared,
    description: "Pause, resume or stop an assessment.",
    parameters: Schema.Struct(AssessmentControlInput.fields),
    success: Assessment,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
);
