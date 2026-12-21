import * as Schema from "effect/Schema";

import { AssessmentId } from "./assessment.ts";
import { NonNegativeInt } from "./baseSchemas.ts";

export const AssessmentUsageInput = Schema.Struct({ assessmentId: AssessmentId });
export type AssessmentUsageInput = typeof AssessmentUsageInput.Type;

export const AssessmentUsageRole = Schema.Literals(["planner", "worker", "control"]);
export type AssessmentUsageRole = typeof AssessmentUsageRole.Type;

export const AssessmentUsageBucket = Schema.Struct({
  key: Schema.String,
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  cachedInputTokens: NonNegativeInt,
  reportedTurns: NonNegativeInt,
  partialTurns: NonNegativeInt,
  unreportedTurns: NonNegativeInt,
});
export type AssessmentUsageBucket = typeof AssessmentUsageBucket.Type;

export const AssessmentUsage = Schema.Struct({
  assessmentId: AssessmentId,
  threadCount: NonNegativeInt,
  turnCount: NonNegativeInt,
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  cachedInputTokens: NonNegativeInt,
  reportedTurns: NonNegativeInt,
  partialTurns: NonNegativeInt,
  unreportedTurns: NonNegativeInt,
  byRole: Schema.Array(AssessmentUsageBucket),
  byModel: Schema.Array(AssessmentUsageBucket),
});
export type AssessmentUsage = typeof AssessmentUsage.Type;

export class AssessmentUsageError extends Schema.TaggedError<AssessmentUsageError>()(
  "AssessmentUsageError",
  {
    reason: Schema.Literals(["not-found", "storage"]),
    detail: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "not-found":
        return "The assessment was not found.";
      case "storage":
        return "The assessment usage could not be loaded.";
    }
  }
}
