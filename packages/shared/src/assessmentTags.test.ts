import { describe, expect, it } from "@effect/vitest";

import {
  assessmentControlTag,
  assessmentPlannerTag,
  assessmentTag,
  assessmentWorkerTag,
  isAssessmentThreadTag,
  parseAssessmentThreadTag,
} from "./assessmentTags.ts";

describe("assessmentTags", () => {
  it("round-trips every role and rejects other tags", () => {
    expect(assessmentTag("a-1")).toBe("assessment:a-1");
    expect(parseAssessmentThreadTag(assessmentPlannerTag("a:1"))).toEqual({
      role: "planner",
      assessmentId: "a:1",
    });
    expect(parseAssessmentThreadTag(assessmentWorkerTag("a-1"))).toEqual({
      role: "worker",
      assessmentId: "a-1",
    });
    expect(parseAssessmentThreadTag(assessmentControlTag("a-1"))).toEqual({
      role: "control",
      assessmentId: "a-1",
    });
    expect(isAssessmentThreadTag(assessmentWorkerTag("a-1"))).toBe(true);
    expect(isAssessmentThreadTag(assessmentTag("a-1"))).toBe(false);
    expect(isAssessmentThreadTag("assessment-planner:")).toBe(false);
    expect(isAssessmentThreadTag("assessment-judge:a-1")).toBe(false);
  });
});
