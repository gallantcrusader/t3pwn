import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

const Target = TrimmedNonEmptyString.check(Schema.isMaxLength(2048));
export const EngagementScope = Schema.Struct({
  allowedTargets: Schema.Array(Target).check(Schema.isMaxLength(500)),
  notes: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(10000))),
});
export type EngagementScope = typeof EngagementScope.Type;
export const EngagementScopes = Schema.Record(ProjectId, Schema.NullOr(EngagementScope));
const scopeRevisionFields = {
  revision: PositiveInt,
  changedAt: IsoDateTime,
  changedBy: Schema.NullOr(Schema.String),
};
export const ScopeRevisions = Schema.Record(ProjectId, Schema.Struct(scopeRevisionFields));

export const ScopeAuditEntry = Schema.Struct({
  ...scopeRevisionFields,
  before: Schema.NullOr(EngagementScope),
  after: Schema.NullOr(EngagementScope),
});
export type ScopeAuditEntry = typeof ScopeAuditEntry.Type;

const scopeMutationFields = {
  projectId: ProjectId,
  baseRevision: NonNegativeInt,
};
export const ScopeUpdateInput = Schema.Struct({
  ...scopeMutationFields,
  scope: Schema.NullOr(EngagementScope),
});
export type ScopeUpdateInput = typeof ScopeUpdateInput.Type;

export const ScopeRestoreInput = Schema.Struct({
  ...scopeMutationFields,
  revision: PositiveInt,
});
export type ScopeRestoreInput = typeof ScopeRestoreInput.Type;

export const ScopeHistoryInput = Schema.Struct({
  projectId: ProjectId,
  beforeRevision: Schema.optionalKey(PositiveInt),
});
export type ScopeHistoryInput = typeof ScopeHistoryInput.Type;

export const ScopeHistoryPage = Schema.Struct({
  entries: Schema.Array(ScopeAuditEntry),
  nextBeforeRevision: Schema.NullOr(PositiveInt),
});
export type ScopeHistoryPage = typeof ScopeHistoryPage.Type;

export class ScopeRevisionConflict extends Schema.TaggedError<ScopeRevisionConflict>()(
  "ScopeRevisionConflict",
  { baseRevision: NonNegativeInt, currentRevision: NonNegativeInt },
) {
  override get message() {
    return `Scope changed from revision ${this.baseRevision} to ${this.currentRevision}. Review the latest scope and retry.`;
  }
}

export class ScopeRevisionNotFound extends Schema.TaggedError<ScopeRevisionNotFound>()(
  "ScopeRevisionNotFound",
  { revision: PositiveInt },
) {
  override get message() {
    return `Scope revision ${this.revision} was not found.`;
  }
}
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
