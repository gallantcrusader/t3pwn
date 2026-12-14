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

/**
 * The caller's role on `assessmentId`, from its thread tags. `undefined` means no assessment
 * role at all (a human thread or plain MCP client); `"other"` means a role on another assessment.
 */
export const assessmentRoleFor = (
  tags: ReadonlyArray<string>,
  assessmentId: string,
): AssessmentThreadRole | "other" | undefined => {
  let other = false;
  for (const tag of tags) {
    const parsed = parseAssessmentThreadTag(tag);
    if (parsed === null) continue;
    if (parsed.assessmentId === assessmentId) return parsed.role;
    other = true;
  }
  return other ? "other" : undefined;
};
