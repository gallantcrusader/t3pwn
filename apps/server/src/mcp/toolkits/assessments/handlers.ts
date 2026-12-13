import { AssessmentId, OrchestratorMcpFailure, type ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as AssessmentGraph from "../../../assessments/AssessmentGraphService.ts";
import * as Assessments from "../../../assessments/AssessmentService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, resolveProjectId } from "../../threadAccess.ts";
import { AssessmentsToolkit } from "./tools.ts";

const target = Effect.fn("mcp.assessmentsTarget")(function* (projectId: ProjectId | undefined) {
  const context = yield* readCaller();
  const resolved = yield* resolveProjectId(context, projectId);
  if (context.caller !== undefined && context.caller.projectId !== resolved)
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Use this thread's project for assessments.",
    });
  return { projectId: resolved, service: yield* Assessments.AssessmentService };
});

const ownedTarget = Effect.fn("mcp.assessmentsOwnedTarget")(function* (assessmentId: AssessmentId) {
  const context = yield* readCaller();
  const projectId = yield* resolveProjectId(context, undefined);
  const service = yield* Assessments.AssessmentService;
  const assessment = yield* service.get(assessmentId);
  if (assessment.projectId !== projectId)
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Use an assessment from this thread's project.",
    });
  return { assessment, service };
});

export const layer = McpToolAccess.toLayer(AssessmentsToolkit, {
  create_assessment: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const { projectId, service } = yield* target(input.projectId);
        return yield* service.create({ ...input, projectId });
      }),
    { linkedCallers: "allowed" },
  ),
  list_assessments: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projectId, service } = yield* target(input.projectId);
      return yield* service.list({ ...input, projectId });
    }),
  ),
  assessment_target_add: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const { service } = yield* ownedTarget(input.assessmentId);
      return yield* service.addTargets(input);
    }),
  ),
  assessment_target_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { service } = yield* ownedTarget(input.id);
      return yield* service.listTargets(input.id);
    }),
  ),
  assessment_coverage: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { service } = yield* ownedTarget(input.id);
      return yield* service.coverage(input.id);
    }),
  ),
  assessment_overview: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { service } = yield* ownedTarget(input.id);
      return yield* service.overview(input.id);
    }),
  ),
  assessment_goal_add: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const { service } = yield* ownedTarget(input.assessmentId);
      return yield* service.addGoals(input);
    }),
  ),
  assessment_intent_add: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const { service } = yield* ownedTarget(input.assessmentId);
      return yield* service.addIntents(input);
    }),
  ),
  assessment_fact_record: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const { service } = yield* ownedTarget(input.assessmentId);
      return yield* service.recordFact(input);
    }),
  ),
  assessment_hint_add: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      yield* ownedTarget(input.assessmentId);
      return yield* (yield* AssessmentGraph.AssessmentGraphService).addHints(input);
    }),
  ),
  assessment_intent_control: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      yield* ownedTarget(input.assessmentId);
      return yield* (yield* AssessmentGraph.AssessmentGraphService).controlIntent(input);
    }),
  ),
  assessment_todos_update: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      yield* ownedTarget(input.assessmentId);
      return yield* (yield* AssessmentGraph.AssessmentGraphService).updateTodos(input);
    }),
  ),
  assessment_activity_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      yield* ownedTarget(input.assessmentId);
      return yield* (yield* AssessmentGraph.AssessmentGraphService).activity(input);
    }),
  ),
  control_assessment: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const { service } = yield* ownedTarget(input.id);
      return yield* service.control(input);
    }),
  ),
});
