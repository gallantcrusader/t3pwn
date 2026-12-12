import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnId,
} from "./baseSchemas.ts";
import { SecurityWorkflowStartInput } from "./securityWorkflow.ts";
import { TargetAssetId } from "./targetAsset.ts";
import { TrafficEvidenceSnapshot, TrafficExchangeId, TrafficSnapshotId } from "./traffic.ts";

export const FindingId = TrimmedNonEmptyString.pipe(Schema.brand("FindingId"));
export type FindingId = typeof FindingId.Type;
export const FindingSeverity = Schema.Literals(["critical", "high", "medium", "low", "info"]);
export type FindingSeverity = typeof FindingSeverity.Type;
export const FindingStatus = Schema.Literals([
  "open",
  "confirmed",
  "fixed",
  "false-positive",
  "wont-fix",
]);
export type FindingStatus = typeof FindingStatus.Type;
/** A source location. Rows written before evidence kinds existed decode as `source`. */
export const FindingSourceEvidence = Schema.Struct({
  kind: Schema.Literal("source").pipe(Schema.withDecodingDefault(Effect.succeed("source"))),
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
  startLine: PositiveInt,
  endLine: PositiveInt,
  snippet: Schema.String.check(Schema.isMaxLength(16000)),
}).check(
  Schema.makeFilter((value) => value.endLine >= value.startLine, {
    expected: "endLine at or after startLine",
  }),
);
export type FindingSourceEvidence = typeof FindingSourceEvidence.Type;
/** A command and the output that proves the finding. */
export const FindingCommandEvidence = Schema.Struct({
  kind: Schema.Literal("command"),
  command: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
  output: Schema.String.check(Schema.isMaxLength(16000)),
  note: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
});
export type FindingCommandEvidence = typeof FindingCommandEvidence.Type;
/** A captured request/response pair, captured by the traffic proxy and frozen as a snapshot. */
export const FindingHttpEvidence = Schema.Struct({
  kind: Schema.Literal("http"),
  snapshotId: TrafficSnapshotId,
  note: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
});
export type FindingHttpEvidence = typeof FindingHttpEvidence.Type;
/** Free text, such as a decoded token, diff, or payload. */
export const FindingTextEvidence = Schema.Struct({
  kind: Schema.Literal("text"),
  text: Schema.String.check(Schema.isMaxLength(16000)),
  note: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
});
export type FindingTextEvidence = typeof FindingTextEvidence.Type;
export const FindingEvidence = Schema.Union([
  FindingSourceEvidence,
  FindingCommandEvidence,
  FindingHttpEvidence,
  FindingTextEvidence,
]);
export type FindingEvidence = typeof FindingEvidence.Type;
const content = {
  severity: FindingSeverity,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
  description: TrimmedNonEmptyString.check(Schema.isMaxLength(32000)),
  evidence: Schema.Array(FindingEvidence).check(Schema.isMaxLength(32)),
  suggestedFix: Schema.String.check(Schema.isMaxLength(16000)),
};
export const FindingCreateInput = Schema.Struct({
  projectId: ProjectId,
  threadId: Schema.optional(ThreadId),
  turnId: Schema.optional(TurnId),
  /** Target assets this report concerns. They must already belong to the project. */
  assetIds: Schema.optional(
    Schema.Array(TargetAssetId).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  ),
  /**
   * Captured exchanges to freeze as evidence and bind to this report, in order. The snapshot is
   * taken at report time, so later traffic deletion does not hollow out the evidence.
   */
  trafficRefs: Schema.optional(
    Schema.Array(TrafficExchangeId).check(Schema.isMinLength(1), Schema.isMaxLength(16)),
  ),
  ...content,
  /** Scoped to the reporting thread, so two threads choosing the same key stay separate reports. */
  idempotencyKey: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
});
export type FindingCreateInput = typeof FindingCreateInput.Type;
export const FindingSummary = Schema.Struct({
  id: FindingId,
  projectId: ProjectId,
  threadId: Schema.NullOr(ThreadId),
  turnId: Schema.NullOr(TurnId),
  severity: FindingSeverity,
  title: content.title,
  status: FindingStatus,
  createdAt: IsoDateTime,
  assetIds: Schema.Array(TargetAssetId).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  // The fields below are absent from environments that predate merging.
  /** The primary this report was merged into. A merged report is left out of lists. */
  mergedInto: Schema.NullOr(FindingId).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /** How many other reports were merged into this one. */
  duplicateCount: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
});
export type FindingSummary = typeof FindingSummary.Type;
/** A report merged into a primary. It keeps its own evidence, origin and report time. */
export const FindingDuplicate = Schema.Struct({
  id: FindingId,
  threadId: Schema.NullOr(ThreadId),
  turnId: Schema.NullOr(TurnId),
  /** Null when the report has no thread or the thread was deleted. */
  threadTitle: Schema.NullOr(Schema.String),
  severity: FindingSeverity,
  title: content.title,
  createdAt: IsoDateTime,
  evidence: content.evidence,
});
export type FindingDuplicate = typeof FindingDuplicate.Type;
export const FindingWorkflowRunStatus = Schema.Literals([
  "working",
  "completed",
  "failed",
  "stopped",
  "idle",
  "unavailable",
]);
export type FindingWorkflowRunStatus = typeof FindingWorkflowRunStatus.Type;
/** A security workflow thread started from a finding. The link outlives the thread. */
export const FindingWorkflowRun = Schema.Struct({
  threadId: ThreadId,
  templateId: Schema.String,
  startedAt: IsoDateTime,
  /** Null when the thread was deleted; `status` is then "unavailable". */
  threadTitle: Schema.NullOr(Schema.String),
  status: FindingWorkflowRunStatus,
  /** Commits made in the run's checkout since it started, newest first. Empty when unknown. */
  commits: Schema.Array(Schema.Struct({ sha: Schema.String, subject: Schema.String })),
});
export type FindingWorkflowRun = typeof FindingWorkflowRun.Type;
export const FindingTrafficRole = Schema.Literals([
  "request",
  "response",
  "supporting",
  "exploit",
  "verification",
]);
export type FindingTrafficRole = typeof FindingTrafficRole.Type;
/** One captured request/response frozen onto a finding. */
export const FindingTrafficBinding = Schema.Struct({
  id: TrimmedNonEmptyString,
  findingId: FindingId,
  snapshotId: TrafficSnapshotId,
  role: FindingTrafficRole,
  note: Schema.String,
  position: NonNegativeInt,
  createdAt: IsoDateTime,
  snapshot: TrafficEvidenceSnapshot,
});
export type FindingTrafficBinding = typeof FindingTrafficBinding.Type;
export const Finding = Schema.Struct({
  ...FindingSummary.fields,
  ...content,
  assetIds: Schema.Array(TargetAssetId).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  duplicates: Schema.Array(FindingDuplicate).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** Includes the runs started from reports merged into this one. */
  workflowRuns: Schema.Array(FindingWorkflowRun).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  trafficBindings: Schema.Array(FindingTrafficBinding).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
export type Finding = typeof Finding.Type;
export const FindingKey = Schema.Struct({ projectId: ProjectId, id: FindingId });
export type FindingKey = typeof FindingKey.Type;
export const FindingTrafficBindInput = Schema.Struct({
  ...FindingKey.fields,
  /** The captured exchange to snapshot and bind. Reusing an exchange keeps one snapshot. */
  exchangeId: TrafficExchangeId,
  role: Schema.optional(FindingTrafficRole),
  note: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
});
export type FindingTrafficBindInput = typeof FindingTrafficBindInput.Type;
export const FindingTrafficRemoveInput = Schema.Struct({
  ...FindingKey.fields,
  bindingId: TrimmedNonEmptyString,
});
export type FindingTrafficRemoveInput = typeof FindingTrafficRemoveInput.Type;
export const FindingUpdateStatusInput = Schema.Struct({
  ...FindingKey.fields,
  status: FindingStatus,
});
export type FindingUpdateStatusInput = typeof FindingUpdateStatusInput.Type;
/** `id` is the primary that stays in the list; `duplicateIds` fold into it. */
export const FindingMergeInput = Schema.Struct({
  ...FindingKey.fields,
  duplicateIds: Schema.Array(FindingId).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
});
export type FindingMergeInput = typeof FindingMergeInput.Type;
/**
 * Starts a security workflow for a finding (`id`): the thread is tagged with the finding, the
 * finding records the run, and an empty `finding` input is filled from the finding as it is now.
 */
export const FindingStartWorkflowInput = Schema.Struct({
  ...SecurityWorkflowStartInput.fields,
  id: FindingId,
});
export type FindingStartWorkflowInput = typeof FindingStartWorkflowInput.Type;
export const FindingListInput = Schema.Struct({
  projectId: ProjectId,
  cursor: Schema.optional(NonNegativeInt),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  severity: Schema.optional(FindingSeverity),
  status: Schema.optional(FindingStatus),
  /** Only reports linked to this target asset. */
  assetId: Schema.optional(TargetAssetId),
});
export type FindingListInput = typeof FindingListInput.Type;
export const FindingListResult = Schema.Struct({
  findings: Schema.Array(FindingSummary),
  nextCursor: Schema.NullOr(NonNegativeInt),
});
export type FindingListResult = typeof FindingListResult.Type;
export class FindingError extends Schema.TaggedError<FindingError>()("FindingError", {
  reason: Schema.Literals(["not-found", "invalid-reference", "invalid-merge", "storage"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "not-found":
        return "The project or finding was not found.";
      case "invalid-reference":
        return "The finding's thread or turn does not belong to this project.";
      case "invalid-merge":
        return "A finding cannot be merged into itself or into a finding that is already merged. Merge into the primary instead.";
      case "storage":
        return "The finding could not be saved or loaded.";
    }
  }
}
