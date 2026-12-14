import * as Schema from "effect/Schema";

import { AssessmentId } from "./assessment.ts";
import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ToolPolicyRuleId = TrimmedNonEmptyString.pipe(Schema.brand("ToolPolicyRuleId"));
export type ToolPolicyRuleId = typeof ToolPolicyRuleId.Type;
export const ToolApprovalId = TrimmedNonEmptyString.pipe(Schema.brand("ToolApprovalId"));
export type ToolApprovalId = typeof ToolApprovalId.Type;
export const ToolAuditId = TrimmedNonEmptyString.pipe(Schema.brand("ToolAuditId"));
export type ToolAuditId = typeof ToolAuditId.Type;

export const ToolPolicyAction = Schema.Literals(["allow", "deny", "ask"]);
export type ToolPolicyAction = typeof ToolPolicyAction.Type;

/** What a tool call ends up doing once any approval is settled. */
export const ToolPolicyEffectiveAction = Schema.Literals(["allow", "deny"]);
export type ToolPolicyEffectiveAction = typeof ToolPolicyEffectiveAction.Type;

const Priority = Schema.Int.check(Schema.isBetween({ minimum: -100_000, maximum: 100_000 }));
/**
 * `Tool` or `Tool(input)`. The tool part is `|`-separated globs; the input part is a glob
 * matched anywhere in the call's subject text, or `re:<regex>`.
 */
const ToolPattern = TrimmedNonEmptyString.check(Schema.isMaxLength(2_000));
const Note = Schema.String.check(Schema.isMaxLength(2_000));
const ListLimit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }));

/**
 * A rule with neither id applies everywhere; `projectId` alone to that project; `assessmentId`
 * to that assessment. Narrower scopes are checked first.
 */
export const ToolPolicyRule = Schema.Struct({
  id: ToolPolicyRuleId,
  projectId: Schema.NullOr(ProjectId),
  assessmentId: Schema.NullOr(AssessmentId),
  priority: Schema.Int,
  toolPattern: Schema.String,
  action: ToolPolicyAction,
  note: Schema.String,
  enabled: Schema.Boolean,
  builtin: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type ToolPolicyRule = typeof ToolPolicyRule.Type;

export const ToolPolicyRuleListInput = Schema.Struct({
  /** Omit both for every rule; set one to list that scope's own rules. */
  projectId: Schema.optional(ProjectId),
  assessmentId: Schema.optional(AssessmentId),
});
export type ToolPolicyRuleListInput = typeof ToolPolicyRuleListInput.Type;

export const ToolPolicyRuleListResult = Schema.Struct({ rules: Schema.Array(ToolPolicyRule) });
export type ToolPolicyRuleListResult = typeof ToolPolicyRuleListResult.Type;

export const ToolPolicyRuleCreateInput = Schema.Struct({
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  assessmentId: Schema.optional(Schema.NullOr(AssessmentId)),
  priority: Schema.optional(Priority),
  toolPattern: ToolPattern,
  action: ToolPolicyAction,
  note: Schema.optional(Note),
  enabled: Schema.optional(Schema.Boolean),
});
export type ToolPolicyRuleCreateInput = typeof ToolPolicyRuleCreateInput.Type;

export const ToolPolicyRuleUpdateInput = Schema.Struct({
  id: ToolPolicyRuleId,
  priority: Schema.optional(Priority),
  toolPattern: Schema.optional(ToolPattern),
  action: Schema.optional(ToolPolicyAction),
  note: Schema.optional(Note),
  enabled: Schema.optional(Schema.Boolean),
});
export type ToolPolicyRuleUpdateInput = typeof ToolPolicyRuleUpdateInput.Type;

export const ToolPolicyRuleDeleteInput = Schema.Struct({ id: ToolPolicyRuleId });
export type ToolPolicyRuleDeleteInput = typeof ToolPolicyRuleDeleteInput.Type;

export const ToolApprovalStatus = Schema.Literals([
  "pending",
  "allowed",
  "denied",
  "timeout",
  "cancelled",
]);
export type ToolApprovalStatus = typeof ToolApprovalStatus.Type;

export const ToolApprovalEntry = Schema.Struct({
  id: ToolApprovalId,
  assessmentId: Schema.NullOr(AssessmentId),
  threadId: Schema.NullOr(ThreadId),
  toolName: Schema.String,
  /** Bounded JSON of the tool input; it may be truncated. */
  toolInputJson: Schema.String,
  action: ToolPolicyAction,
  status: ToolApprovalStatus,
  ruleId: Schema.NullOr(ToolPolicyRuleId),
  requestedAt: IsoDateTime,
  decidedAt: Schema.NullOr(IsoDateTime),
  decidedBy: Schema.NullOr(Schema.String),
  note: Schema.String,
});
export type ToolApprovalEntry = typeof ToolApprovalEntry.Type;

export const ToolApprovalListInput = Schema.Struct({
  assessmentId: Schema.optional(AssessmentId),
  threadId: Schema.optional(ThreadId),
  status: Schema.optional(ToolApprovalStatus),
  limit: Schema.optional(ListLimit),
});
export type ToolApprovalListInput = typeof ToolApprovalListInput.Type;

export const ToolApprovalListResult = Schema.Struct({
  approvals: Schema.Array(ToolApprovalEntry),
});
export type ToolApprovalListResult = typeof ToolApprovalListResult.Type;

export const ToolApprovalDecisionInput = Schema.Struct({
  id: ToolApprovalId,
  decision: ToolPolicyEffectiveAction,
  note: Schema.optional(Note),
});
export type ToolApprovalDecisionInput = typeof ToolApprovalDecisionInput.Type;

export const ToolApprovalDecisionResult = Schema.Struct({
  approval: ToolApprovalEntry,
  /** False when the approval already carried this same decision. */
  changed: Schema.Boolean,
});
export type ToolApprovalDecisionResult = typeof ToolApprovalDecisionResult.Type;

export const ToolAuditStatus = Schema.Literals([
  "allowed",
  "denied",
  "timeout",
  "cancelled",
  "completed",
  "failed",
]);
export type ToolAuditStatus = typeof ToolAuditStatus.Type;

export const ToolAuditEntry = Schema.Struct({
  id: ToolAuditId,
  assessmentId: Schema.NullOr(AssessmentId),
  threadId: Schema.NullOr(ThreadId),
  toolName: Schema.String,
  inputDigest: Schema.String,
  /** Bounded JSON of the tool input; it may be truncated. */
  inputJson: Schema.String,
  action: ToolPolicyAction,
  effectiveAction: ToolPolicyEffectiveAction,
  ruleId: Schema.NullOr(ToolPolicyRuleId),
  approvalId: Schema.NullOr(ToolApprovalId),
  status: ToolAuditStatus,
  outputDigest: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
});
export type ToolAuditEntry = typeof ToolAuditEntry.Type;

export const ToolAuditListInput = Schema.Struct({
  assessmentId: Schema.optional(AssessmentId),
  threadId: Schema.optional(ThreadId),
  /** Entries created strictly before this time, for paging newest first. */
  before: Schema.optional(IsoDateTime),
  limit: Schema.optional(ListLimit),
});
export type ToolAuditListInput = typeof ToolAuditListInput.Type;

export const ToolAuditListResult = Schema.Struct({ entries: Schema.Array(ToolAuditEntry) });
export type ToolAuditListResult = typeof ToolAuditListResult.Type;

export const ToolPolicyEvaluationInput = Schema.Struct({
  /** Resolved from `threadId` when omitted and the thread belongs to an assessment. */
  assessmentId: Schema.optional(AssessmentId),
  projectId: Schema.optional(ProjectId),
  threadId: Schema.optional(ThreadId),
  toolName: TrimmedNonEmptyString,
  toolInput: Schema.Unknown,
});
export type ToolPolicyEvaluationInput = typeof ToolPolicyEvaluationInput.Type;

/**
 * `action` is `allow` or `deny` once evaluation finishes; `ask` only from a match that has not
 * waited for its approval.
 */
export const ToolPolicyDecision = Schema.Struct({
  action: ToolPolicyAction,
  ruleId: Schema.NullOr(ToolPolicyRuleId),
  note: Schema.String,
  approvalId: Schema.optional(ToolApprovalId),
  auditId: Schema.optional(ToolAuditId),
});
export type ToolPolicyDecision = typeof ToolPolicyDecision.Type;

export class ToolPolicyError extends Schema.TaggedError<ToolPolicyError>()("ToolPolicyError", {
  reason: Schema.Literals(["not-found", "invalid", "conflict", "storage"]),
  detail: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "not-found":
        return "The tool policy rule or approval was not found.";
      case "invalid":
        return `The tool policy rule is not valid${this.detail === undefined ? "" : `: ${this.detail}`}.`;
      case "conflict":
        return `The approval was already decided${this.detail === undefined ? "" : `: ${this.detail}`}.`;
      case "storage":
        return "The tool policy could not be saved or loaded.";
    }
  }
}
