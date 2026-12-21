import type { AssessmentThreadRole } from "@t3tools/shared/assessmentTags";

/** Assessment tools a worker never needs; the handler still rejects them if called. */
const PLANNER_AND_CONTROL_ONLY: ReadonlySet<string> = new Set([
  "assessment_goal_add",
  "assessment_intent_add",
  "assessment_hint_add",
  "assessment_todos_update",
  "assessment_goal_met",
  "assessment_kill_work",
  "assessment_steer_work",
]);

const CONTROL_ONLY: ReadonlySet<string> = new Set([
  "assessment_constraint_add",
  "control_assessment",
]);

const WORKER_ONLY: ReadonlySet<string> = new Set(["assessment_fact_record"]);

/** Assessment threads own their work; spawning more top-level threads is the engine's job. */
const THREAD_SPAWNING: ReadonlySet<string> = new Set([
  "swarm_start",
  "delegate_task",
  "create_threads",
]);

const PLANNER_ONLY: ReadonlySet<string> = new Set([
  "create_assessment",
  "list_assessment_templates",
  "list_assessments",
]);

/**
 * Whether a thread in `role` should be offered this assessment tool during discovery.
 * Invocation-time handlers remain authoritative; this only trims the advertised list.
 */
export const assessmentToolAllowedForRole = (
  role: AssessmentThreadRole,
  toolName: string,
): boolean => {
  if (THREAD_SPAWNING.has(toolName)) return false;
  if (PLANNER_ONLY.has(toolName)) return role === "planner";
  if (PLANNER_AND_CONTROL_ONLY.has(toolName)) return role !== "worker";
  if (CONTROL_ONLY.has(toolName)) return role === "control";
  if (WORKER_ONLY.has(toolName)) return role === "worker";
  return true;
};

export const isAssessmentToolName = (toolName: string): boolean =>
  toolName.startsWith("assessment_") ||
  THREAD_SPAWNING.has(toolName) ||
  PLANNER_ONLY.has(toolName) ||
  CONTROL_ONLY.has(toolName) ||
  WORKER_ONLY.has(toolName);
