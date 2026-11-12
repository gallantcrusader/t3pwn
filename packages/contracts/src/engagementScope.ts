import * as Schema from "effect/Schema";
import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

const Target = TrimmedNonEmptyString.check(Schema.isMaxLength(2048));
export const EngagementScope = Schema.Struct({
  allowedTargets: Schema.Array(Target).check(Schema.isMaxLength(500)),
  notes: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(10000))),
});
export type EngagementScope = typeof EngagementScope.Type;
export const EngagementScopes = Schema.Record(ProjectId, Schema.NullOr(EngagementScope));
export const ScopeUpdateInput = Schema.Struct({
  projectId: ProjectId,
  scope: Schema.NullOr(EngagementScope),
});
export const ScopeCheckResult = Schema.Struct({
  allowed: Schema.Boolean,
  configured: Schema.Boolean,
  reason: Schema.String,
  matchedRule: Schema.optionalKey(Schema.String),
});
export type ScopeCheckResult = typeof ScopeCheckResult.Type;
export class EngagementScopeError extends Schema.TaggedError<EngagementScopeError>()(
  "EngagementScopeError",
  {
    operation: Schema.Literals(["read", "update", "validate"]),
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return `Engagement scope ${this.operation} failed.`;
  }
}
export const BinaryAnalysisCapabilities = Schema.Struct({
  java: Schema.Boolean,
  ghidra: Schema.Boolean,
  zeroverse: Schema.Boolean,
  zeroverseMcp: Schema.Boolean,
  mcpConfiguration: Schema.Literal("provider-native"),
});
