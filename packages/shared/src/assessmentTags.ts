export type AssessmentThreadRole = "planner" | "worker" | "control";

export interface AssessmentThreadTag {
  readonly role: AssessmentThreadRole;
  readonly assessmentId: string;
}

const ROLES: ReadonlyArray<AssessmentThreadRole> = ["planner", "worker", "control"];

// Role sits in the prefix so ids containing ':' still parse unambiguously.
const rolePrefix = (role: AssessmentThreadRole) => `assessment-${role}:`;

export const assessmentTag = (assessmentId: string): string => `assessment:${assessmentId}`;

export const assessmentPlannerTag = (assessmentId: string): string =>
  `${rolePrefix("planner")}${assessmentId}`;

export const assessmentWorkerTag = (assessmentId: string): string =>
  `${rolePrefix("worker")}${assessmentId}`;

export const assessmentControlTag = (assessmentId: string): string =>
  `${rolePrefix("control")}${assessmentId}`;

export const parseAssessmentThreadTag = (tag: string): AssessmentThreadTag | null => {
  for (const role of ROLES) {
    const prefix = rolePrefix(role);
    if (tag.startsWith(prefix) && tag.length > prefix.length) {
      return { role, assessmentId: tag.slice(prefix.length) };
    }
  }
  return null;
};

export const isAssessmentThreadTag = (tag: string): boolean =>
  parseAssessmentThreadTag(tag) !== null;
