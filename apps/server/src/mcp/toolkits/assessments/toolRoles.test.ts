import { describe, expect, it } from "@effect/vitest";
import { assessmentToolAllowedForRole, isAssessmentToolName } from "./toolRoles.ts";

describe("assessment tool roles", () => {
  it("offers planning tools to planners, not workers", () => {
    expect(assessmentToolAllowedForRole("planner", "assessment_goal_add")).toBe(true);
    expect(assessmentToolAllowedForRole("planner", "assessment_fact_record")).toBe(false);
    expect(assessmentToolAllowedForRole("worker", "assessment_goal_add")).toBe(false);
    expect(assessmentToolAllowedForRole("worker", "assessment_fact_record")).toBe(true);
    expect(assessmentToolAllowedForRole("worker", "assessment_intent_control")).toBe(true);
    expect(assessmentToolAllowedForRole("worker", "assessment_overview")).toBe(true);
  });

  it("keeps control tools to the control role and creation to planners", () => {
    expect(assessmentToolAllowedForRole("control", "assessment_constraint_add")).toBe(true);
    expect(assessmentToolAllowedForRole("planner", "assessment_constraint_add")).toBe(false);
    expect(assessmentToolAllowedForRole("planner", "control_assessment")).toBe(false);
    expect(assessmentToolAllowedForRole("worker", "create_assessment")).toBe(false);
    expect(assessmentToolAllowedForRole("planner", "create_assessment")).toBe(true);
  });

  it("hides thread-spawning tools from assessment roles", () => {
    expect(assessmentToolAllowedForRole("planner", "swarm_start")).toBe(false);
    expect(assessmentToolAllowedForRole("worker", "delegate_task")).toBe(false);
    expect(assessmentToolAllowedForRole("planner", "create_threads")).toBe(false);
  });

  it("does not classify ordinary T3 tools as assessment tools", () => {
    expect(isAssessmentToolName("assessment_overview")).toBe(true);
    expect(isAssessmentToolName("create_assessment")).toBe(true);
    expect(isAssessmentToolName("swarm_start")).toBe(true);
    expect(isAssessmentToolName("target_asset_search")).toBe(false);
  });
});
