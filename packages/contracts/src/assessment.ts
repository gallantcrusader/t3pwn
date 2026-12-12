import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { TargetAssetId } from "./targetAsset.ts";

export const AssessmentId = TrimmedNonEmptyString.pipe(Schema.brand("AssessmentId"));
export type AssessmentId = typeof AssessmentId.Type;

export const AssessmentStatus = Schema.Literals([
  "created",
  "queued",
  "running",
  "paused",
  "settling",
  "done",
  "timeout",
  "stopped",
  "failed",
  "deleted",
]);
export type AssessmentStatus = typeof AssessmentStatus.Type;

export const AssessmentNodeKind = Schema.Literals([
  "goal",
  "intent",
  "fact",
  "finding",
  "hint",
  "digest",
]);
export type AssessmentNodeKind = typeof AssessmentNodeKind.Type;

export const AssessmentNodeState = Schema.String;
export type AssessmentNodeState = typeof AssessmentNodeState.Type;

const payload = Schema.Record(Schema.String, Schema.Unknown);

export const Assessment = Schema.Struct({
  id: AssessmentId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
  description: Schema.String,
  goal: Schema.String,
  status: AssessmentStatus,
  paused: Schema.Boolean,
  coverageEnabled: Schema.Boolean,
  trafficCaptureEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  plannerRound: NonNegativeInt,
  workerSlots: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Assessment = typeof Assessment.Type;

export const AssessmentCreateInput = Schema.Struct({
  projectId: ProjectId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(32_000))),
  goal: Schema.String.check(Schema.isMaxLength(32_000)),
  workerSlots: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }))),
});
export type AssessmentCreateInput = typeof AssessmentCreateInput.Type;

export const AssessmentTrafficCaptureInput = Schema.Struct({
  id: AssessmentId,
  enabled: Schema.Boolean,
});
export type AssessmentTrafficCaptureInput = typeof AssessmentTrafficCaptureInput.Type;

export const AssessmentListInput = Schema.Struct({
  projectId: ProjectId,
  status: Schema.optional(AssessmentStatus),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  offset: Schema.optional(NonNegativeInt),
});
export type AssessmentListInput = typeof AssessmentListInput.Type;

export const AssessmentListResult = Schema.Struct({
  assessments: Schema.Array(Assessment),
  total: NonNegativeInt,
});
export type AssessmentListResult = typeof AssessmentListResult.Type;

export const AssessmentKey = Schema.Struct({ id: AssessmentId });
export type AssessmentKey = typeof AssessmentKey.Type;

export const AssessmentControlInput = Schema.Struct({
  id: AssessmentId,
  action: Schema.Literals(["pause", "resume", "stop"]),
});
export type AssessmentControlInput = typeof AssessmentControlInput.Type;

export const AssessmentTarget = Schema.Struct({
  id: TrimmedNonEmptyString,
  assessmentId: AssessmentId,
  kind: Schema.Literals([
    "company",
    "root_domain",
    "subdomain",
    "ip",
    "cidr",
    "icp",
    "keyword",
    "asset",
  ]),
  value: TrimmedNonEmptyString.check(Schema.isMaxLength(2_048)),
  assetId: Schema.NullOr(TargetAssetId),
  source: Schema.Literals(["auto", "agent", "manual"]),
  reason: Schema.String,
  createdAt: IsoDateTime,
});
export type AssessmentTarget = typeof AssessmentTarget.Type;

export const AssessmentTargetAddInput = Schema.Struct({
  assessmentId: AssessmentId,
  entries: Schema.Array(
    Schema.Struct({
      kind: AssessmentTarget["fields"]["kind"],
      value: TrimmedNonEmptyString.check(Schema.isMaxLength(2_048)),
      reason: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
});
export type AssessmentTargetAddInput = typeof AssessmentTargetAddInput.Type;

export const AssessmentNodeSummary = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: AssessmentNodeKind,
  state: AssessmentNodeState,
  summary: Schema.String,
  priority: NonNegativeInt,
  assetIds: Schema.Array(TargetAssetId),
});
export type AssessmentNodeSummary = typeof AssessmentNodeSummary.Type;

export const AssessmentNode = Schema.Struct({
  id: TrimmedNonEmptyString,
  assessmentId: AssessmentId,
  kind: AssessmentNodeKind,
  state: AssessmentNodeState,
  payload,
  priority: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type AssessmentNode = typeof AssessmentNode.Type;

export const AssessmentOverview = Schema.Struct({
  assessment: Assessment,
  goals: Schema.Array(AssessmentNodeSummary),
  openIntents: Schema.Array(AssessmentNodeSummary),
  runningIntents: Schema.Array(AssessmentNodeSummary),
  recentFacts: Schema.Array(AssessmentNodeSummary),
  findings: Schema.Array(AssessmentNodeSummary),
  counts: Schema.Struct({
    facts: NonNegativeInt,
    findings: NonNegativeInt,
    openIntents: NonNegativeInt,
  }),
});
export type AssessmentOverview = typeof AssessmentOverview.Type;

export const AssessmentFactInput = Schema.Struct({
  assessmentId: AssessmentId,
  intentId: Schema.optional(Schema.String),
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)),
  detail: Schema.optional(Schema.String.check(Schema.isMaxLength(32_000))),
  evidence: Schema.optional(Schema.String.check(Schema.isMaxLength(32_000))),
  confidence: Schema.optional(Schema.Literals(["observed", "inferred"])),
  assetIds: Schema.optional(Schema.Array(TargetAssetId).check(Schema.isMaxLength(64))),
});
export type AssessmentFactInput = typeof AssessmentFactInput.Type;

export const AssessmentIntentInput = Schema.Struct({
  assessmentId: AssessmentId,
  summaries: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(4_000))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(20),
  ),
  priority: Schema.optional(NonNegativeInt.check(Schema.isLessThanOrEqualTo(10))),
  assetIds: Schema.optional(Schema.Array(TargetAssetId).check(Schema.isMaxLength(64))),
  parentIds: Schema.optional(Schema.Array(Schema.String).check(Schema.isMaxLength(64))),
});
export type AssessmentIntentInput = typeof AssessmentIntentInput.Type;

export const AssessmentGoalInput = Schema.Struct({
  assessmentId: AssessmentId,
  goals: Schema.Array(
    Schema.Struct({
      text: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)),
      vulnClass: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
});
export type AssessmentGoalInput = typeof AssessmentGoalInput.Type;

export class AssessmentError extends Schema.TaggedError<AssessmentError>()("AssessmentError", {
  reason: Schema.Literals(["not-found", "invalid", "out-of-scope", "storage"]),
  target: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "not-found":
        return "The assessment was not found.";
      case "invalid":
        return "The assessment is not valid.";
      case "out-of-scope":
        return `The target ${this.target ?? ""} is outside the engagement scope.`;
      case "storage":
        return "The assessment could not be saved or loaded.";
    }
  }
}

export const AssessmentCoverageEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: AssessmentTarget["fields"]["kind"],
  value: TrimmedNonEmptyString,
  assetId: Schema.NullOr(TargetAssetId),
  assetCount: NonNegativeInt,
  factCount: NonNegativeInt,
  findingCount: NonNegativeInt,
  covered: Schema.Boolean,
});
export type AssessmentCoverageEntry = typeof AssessmentCoverageEntry.Type;

export const AssessmentCoverage = Schema.Struct({
  assessmentId: AssessmentId,
  entries: Schema.Array(AssessmentCoverageEntry),
  counts: Schema.Struct({
    targets: NonNegativeInt,
    covered: NonNegativeInt,
    uncovered: NonNegativeInt,
    assets: NonNegativeInt,
    facts: NonNegativeInt,
    findings: NonNegativeInt,
  }),
});
export type AssessmentCoverage = typeof AssessmentCoverage.Type;

export const AssessmentGateDecision = Schema.Struct({
  allowed: Schema.Boolean,
  reason: Schema.String,
  matchedTargetId: Schema.NullOr(Schema.String),
});
export type AssessmentGateDecision = typeof AssessmentGateDecision.Type;
