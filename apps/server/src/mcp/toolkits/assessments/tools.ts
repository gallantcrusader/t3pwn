import {
  Assessment,
  AssessmentActivityListInput,
  AssessmentActivityListResult,
  AssessmentHintInput,
  AssessmentIntentControlInput,
  AssessmentIntentControlResult,
  AssessmentTodo,
  AssessmentTodosUpdateInput,
  AssessmentConstraint,
  AssessmentConstraintAddInput,
  AssessmentControlInput,
  AssessmentCoverage,
  AssessmentGoalMetInput,
  AssessmentKillWorkInput,
  AssessmentSteerWorkInput,
  AssessmentWorkerTraceInput,
  AssessmentWorkerTraceResult,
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
} from "@t3tools/contracts/assessment";
import {
  AssessmentCreateFromTemplateInput,
  AssessmentTemplateListResult,
  AssessmentTemplateId,
} from "@t3tools/contracts/assessmentOperations";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as AssessmentEngine from "../../../assessments/AssessmentEngine.ts";
import * as AssessmentGraph from "../../../assessments/AssessmentGraphService.ts";
import * as AssessmentOperations from "../../../assessments/AssessmentOperationsService.ts";
import * as Assessments from "../../../assessments/AssessmentService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";

const shared = {
  failure: Schema.Union([AssessmentError, OrchestratorMcpFailure]),
  failureMode: "return" as const,
  dependencies: [
    ThreadManagement.ThreadManagementService,
    Assessments.AssessmentService,
    AssessmentGraph.AssessmentGraphService,
    AssessmentEngine.AssessmentEngine,
    AssessmentOperations.AssessmentOperationsService,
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
      "Create an assessment for a project: the persistent goal and graph that organize a pentest across many threads. Omit projectId to use this thread's project. Pass templateId (`list_assessment_templates`) to start from a template: its goal is used unless you give one. Add goals, intents and facts after creating it.",
    parameters: Schema.Struct({
      ...Struct.omit(AssessmentCreateInput.fields, ["projectId", "goal"]),
      goal: Schema.optional(
        AssessmentCreateInput.fields.goal.annotate({ description: "Required without templateId." }),
      ),
      templateId: Schema.optional(AssessmentTemplateId),
      targets: AssessmentCreateFromTemplateInput.fields.targets.annotate({
        description: "With templateId only. Each must be in the engagement scope.",
      }),
      ...target,
    }),
    success: Assessment,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
  Tool.make("list_assessment_templates", {
    ...shared,
    description:
      "List the assessment templates a project can use, with each one's revision, goal text and default tags. Omit projectId to use this thread's project.",
    parameters: Schema.Struct(target),
    success: AssessmentTemplateListResult,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, true),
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
  Tool.make("assessment_hint_add", {
    ...shared,
    description:
      "Add hints to an assessment: leads or context for later planning, optionally anchored to assets.",
    parameters: Schema.Struct(AssessmentHintInput.fields),
    success: Schema.Array(AssessmentNodeSummary),
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
  Tool.make("assessment_intent_control", {
    ...shared,
    description:
      "Move an intent through its states: claim an open intent, complete or block a running one with a summary or reason, or cancel one.",
    parameters: Schema.Struct(AssessmentIntentControlInput.fields),
    success: AssessmentIntentControlResult,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
  Tool.make("assessment_todos_update", {
    ...shared,
    description: "Replace an assessment's planner todo list, in order.",
    parameters: Schema.Struct(AssessmentTodosUpdateInput.fields),
    success: Schema.Array(AssessmentTodo),
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
  Tool.make("assessment_goal_met", {
    ...shared,
    description:
      "Planner: mark an active goal met, citing the facts or findings that prove it. The assessment settles once no goal is active.",
    parameters: Schema.Struct(AssessmentGoalMetInput.fields),
    success: AssessmentNodeSummary,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
  Tool.make("assessment_worker_trace", {
    ...shared,
    description:
      "Read other workers' recorded steps: list recent ones, search them by text, or get one step's detail by activityId. Pass your own intentId to leave it out.",
    parameters: Schema.Struct(AssessmentWorkerTraceInput.fields),
    success: AssessmentWorkerTraceResult,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, true),
  Tool.make("assessment_kill_work", {
    ...shared,
    description:
      "Planner: stop a running intent's worker and block the intent. What it recorded stays.",
    parameters: Schema.Struct(AssessmentKillWorkInput.fields),
    success: Schema.Struct({}),
  })
    .annotate(Tool.Destructive, true)
    .annotate(Tool.Readonly, false),
  Tool.make("assessment_steer_work", {
    ...shared,
    description: "Planner: send a course correction to a running intent's worker.",
    parameters: Schema.Struct(AssessmentSteerWorkInput.fields),
    success: Schema.Struct({}),
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
  Tool.make("assessment_constraint_add", {
    ...shared,
    description:
      "Add operator constraints to an assessment: allow or deny rules every planner and worker prompt must follow.",
    parameters: Schema.Struct(AssessmentConstraintAddInput.fields),
    success: Schema.Array(AssessmentConstraint),
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
  Tool.make("assessment_activity_list", {
    ...shared,
    description:
      "List an assessment's activity, newest first. Page with the previous result's nextCursor.",
    parameters: Schema.Struct(AssessmentActivityListInput.fields),
    success: AssessmentActivityListResult,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, true),
  Tool.make("control_assessment", {
    ...shared,
    description:
      "Pause, resume or stop an assessment, or archive and unarchive one. A running assessment must be stopped before it is archived.",
    parameters: Schema.Struct({
      id: AssessmentControlInput.fields.id,
      action: Schema.Literals([
        ...AssessmentControlInput.fields.action.literals,
        "archive",
        "unarchive",
      ]),
    }),
    success: Assessment,
  })
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Readonly, false),
);
