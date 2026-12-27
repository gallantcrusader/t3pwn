import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FindingId } from "@t3tools/contracts/finding";

/** A link to one finding names its project and opens that finding's detail. */
export function validateFindingsSearch(raw: Record<string, unknown>) {
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : null);
  const environmentId = text(raw.environmentId);
  const projectId = text(raw.projectId);
  const findingId = text(raw.findingId);
  return {
    ...(environmentId === null ? {} : { environmentId: EnvironmentId.make(environmentId) }),
    ...(projectId === null ? {} : { projectId: ProjectId.make(projectId) }),
    ...(findingId === null ? {} : { findingId: FindingId.make(findingId) }),
  };
}

export type FindingsTarget = ReturnType<typeof validateFindingsSearch>;
