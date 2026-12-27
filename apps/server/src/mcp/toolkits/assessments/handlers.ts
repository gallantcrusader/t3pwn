import { AssessmentId, type AssessmentIntentAction } from "@t3tools/contracts/assessment";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type AssessmentThreadRole, assessmentRoleFor } from "@t3tools/shared/assessmentTags";
import * as Effect from "effect/Effect";
import * as AssessmentEngine from "../../../assessments/AssessmentEngine.ts";
import * as AssessmentGraph from "../../../assessments/AssessmentGraphService.ts";
import * as AssessmentOperations from "../../../assessments/AssessmentOperationsService.ts";
import * as Assessments from "../../../assessments/AssessmentService.ts";
import { governed } from "../../../policy/toolPolicyGate.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, resolveProjectId } from "../../threadAccess.ts";
import { AssessmentsToolkit } from "./tools.ts";

const ANY_ROLE: ReadonlyArray<AssessmentThreadRole> = ["planner", "worker", "control"];
const PLANNING: ReadonlyArray<AssessmentThreadRole> = ["planner", "control"];
const WORKING: ReadonlyArray<AssessmentThreadRole> = ["worker"];
const CONTROL: ReadonlyArray<AssessmentThreadRole> = ["control"];

// Workers finish their own intent; planners and the control thread only cancel.
const INTENT_ACTIONS: Record<AssessmentThreadRole, ReadonlyArray<AssessmentIntentAction>> = {
  planner: ["cancel"],
  control: ["cancel"],
  worker: ["complete", "block"],
};

const roleDenied = (role: AssessmentThreadRole, allowed: ReadonlyArray<string>) =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: `This thread is the assessment ${role}; only the ${allowed.join("/")} role can do this.`,
  });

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

/**
 * Callers without assessment tags (humans, plain MCP clients) keep every tool; engine threads
 * are held to their role. Enforced here because the advertised tool list is not per-caller.
 */
const ownedTarget = Effect.fn("mcp.assessmentsOwnedTarget")(function* (
  assessmentId: AssessmentId,
  roles: ReadonlyArray<AssessmentThreadRole>,
) {
  const context = yield* readCaller();
  const projectId = yield* resolveProjectId(context, undefined);
  const service = yield* Assessments.AssessmentService;
  const assessment = yield* service.get(assessmentId);
  if (assessment.projectId !== projectId)
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Use an assessment from this thread's project.",
    });
  const role = assessmentRoleFor(context.caller?.tags ?? [], assessmentId);
  if (role === "other")
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "This thread belongs to a different assessment.",
    });
  if (role !== undefined && !roles.includes(role)) return yield* roleDenied(role, roles);
  return { assessment, service, role };
});

/**
 * A mutation on one assessment: access and role checks first, then the tool policy gate, so a
 * refused caller never raises an approval.
 */
const governedWrites = <P, A, E, R>(
  toolName: string,
  assessmentIdOf: (input: P) => AssessmentId,
  roles: ReadonlyArray<AssessmentThreadRole>,
  handle: (
    input: P,
    owned: Effect.Success<ReturnType<typeof ownedTarget>>,
  ) => Effect.Effect<A, E, R>,
) =>
  McpToolAccess.writes((input: P) =>
    ownedTarget(assessmentIdOf(input), roles).pipe(
      Effect.flatMap((owned) =>
        governed(toolName, assessmentIdOf, (params: P) => handle(params, owned))(input),
      ),
    ),
  );

export const layer = McpToolAccess.toLayer(AssessmentsToolkit, {
  create_assessment: McpToolAccess.writes(
    ({ environmentId: _environmentId, templateId, targets, ...input }) =>
      Effect.gen(function* () {
        const { projectId, service } = yield* target(input.projectId);
        if (templateId !== undefined) {
          const operations = yield* AssessmentOperations.AssessmentOperationsService;
          return yield* operations.createFromTemplate({
            ...input,
            projectId,
            templateId,
            targets,
            description: input.description ?? "",
          });
        }
        const { goal } = input;
        if (goal === undefined || targets !== undefined)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message:
              goal === undefined
                ? "Give a goal, or a templateId to use its goal."
                : "targets needs a templateId. Without one, use assessment_target_add.",
          });
        return yield* service.create({ ...input, goal, projectId });
      }),
    { linkedCallers: "allowed" },
  ),
  list_assessment_templates: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projectId } = yield* target(input.projectId);
      const operations = yield* AssessmentOperations.AssessmentOperationsService;
      return yield* operations.listTemplates({ projectId });
    }),
  ),
  list_assessments: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projectId, service } = yield* target(input.projectId);
      return yield* service.list({ ...input, projectId });
    }),
  ),
  assessment_target_add: governedWrites(
    "assessment_target_add",
    (input) => input.assessmentId,
    ANY_ROLE,
    (input, { service }) => service.addTargets(input),
  ),
  assessment_target_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { service } = yield* ownedTarget(input.id, ANY_ROLE);
      return yield* service.listTargets(input.id);
    }),
  ),
  assessment_coverage: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { service } = yield* ownedTarget(input.id, ANY_ROLE);
      return yield* service.coverage(input.id);
    }),
  ),
  assessment_overview: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { service } = yield* ownedTarget(input.id, ANY_ROLE);
      return yield* service.overview(input.id);
    }),
  ),
  assessment_goal_add: governedWrites(
    "assessment_goal_add",
    (input) => input.assessmentId,
    PLANNING,
    (input, { service }) => service.addGoals(input),
  ),
  assessment_intent_add: governedWrites(
    "assessment_intent_add",
    (input) => input.assessmentId,
    PLANNING,
    (input, { service }) => service.addIntents(input),
  ),
  assessment_fact_record: governedWrites(
    "assessment_fact_record",
    (input) => input.assessmentId,
    WORKING,
    (input, { service }) => service.recordFact(input),
  ),
  assessment_hint_add: governedWrites(
    "assessment_hint_add",
    (input) => input.assessmentId,
    PLANNING,
    (input) =>
      Effect.gen(function* () {
        return yield* (yield* AssessmentGraph.AssessmentGraphService).addHints(input);
      }),
  ),
  assessment_intent_control: governedWrites(
    "assessment_intent_control",
    (input) => input.assessmentId,
    ANY_ROLE,
    (input, { role }) =>
      Effect.gen(function* () {
        if (role !== undefined && !INTENT_ACTIONS[role].includes(input.action))
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `The assessment ${role} role can only ${INTENT_ACTIONS[role].join(" or ")} intents.`,
          });
        return yield* (yield* AssessmentGraph.AssessmentGraphService).controlIntent(input);
      }),
  ),
  assessment_todos_update: governedWrites(
    "assessment_todos_update",
    (input) => input.assessmentId,
    PLANNING,
    (input) =>
      Effect.gen(function* () {
        return yield* (yield* AssessmentGraph.AssessmentGraphService).updateTodos(input);
      }),
  ),
  assessment_goal_met: governedWrites(
    "assessment_goal_met",
    (input) => input.assessmentId,
    PLANNING,
    (input) =>
      Effect.gen(function* () {
        return yield* (yield* AssessmentEngine.AssessmentEngine).markGoalMet(input);
      }),
  ),
  assessment_worker_trace: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      yield* ownedTarget(input.assessmentId, ANY_ROLE);
      return yield* (yield* AssessmentGraph.AssessmentGraphService).workerTrace(input);
    }),
  ),
  assessment_kill_work: governedWrites(
    "assessment_kill_work",
    (input) => input.assessmentId,
    PLANNING,
    (input) =>
      Effect.gen(function* () {
        yield* (yield* AssessmentEngine.AssessmentEngine).killWork(input);
        return {};
      }),
  ),
  assessment_steer_work: governedWrites(
    "assessment_steer_work",
    (input) => input.assessmentId,
    PLANNING,
    (input) =>
      Effect.gen(function* () {
        yield* (yield* AssessmentEngine.AssessmentEngine).steerWork(input);
        return {};
      }),
  ),
  assessment_constraint_add: governedWrites(
    "assessment_constraint_add",
    (input) => input.assessmentId,
    CONTROL,
    (input) =>
      Effect.gen(function* () {
        return yield* (yield* AssessmentGraph.AssessmentGraphService).addConstraints(input);
      }),
  ),
  assessment_activity_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      yield* ownedTarget(input.assessmentId, ANY_ROLE);
      return yield* (yield* AssessmentGraph.AssessmentGraphService).activity(input);
    }),
  ),
  control_assessment: governedWrites(
    "control_assessment",
    (input) => input.id,
    CONTROL,
    ({ id, action }) =>
      Effect.gen(function* () {
        if (action === "archive" || action === "unarchive") {
          const operations = yield* AssessmentOperations.AssessmentOperationsService;
          return yield* operations.archive({ assessmentId: id, archived: action === "archive" });
        }
        return yield* (yield* AssessmentEngine.AssessmentEngine).control({ id, action });
      }),
  ),
});
