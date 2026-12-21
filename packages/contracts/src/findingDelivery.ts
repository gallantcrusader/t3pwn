import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { AssessmentId } from "./assessment.ts";
import { FindingId, FindingStatus } from "./finding.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

export const FindingRetestId = TrimmedNonEmptyString.pipe(Schema.brand("FindingRetestId"));
export type FindingRetestId = typeof FindingRetestId.Type;
export const FindingRetestStatus = Schema.Literals(["running", "completed", "failed", "cancelled"]);
export type FindingRetestStatus = typeof FindingRetestStatus.Type;
export const FindingRetestVerdict = Schema.Literals(["fixed", "not-fixed", "inconclusive"]);
export type FindingRetestVerdict = typeof FindingRetestVerdict.Type;

/** Starts an independent thread that re-checks a finding. One retest runs per finding at a time. */
export const FindingRetestInput = Schema.Struct({
  projectId: ProjectId,
  findingId: FindingId,
  /** The assessment the retest belongs to; its activity records the retest. */
  assessmentId: Schema.optional(AssessmentId),
  modelSelection: ModelSelection,
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
});
export type FindingRetestInput = typeof FindingRetestInput.Type;
export const FindingRetestResult = Schema.Struct({
  retestId: FindingRetestId,
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
});
export type FindingRetestResult = typeof FindingRetestResult.Type;

export const FindingRetestVerdictInput = Schema.Struct({
  projectId: ProjectId,
  findingId: FindingId,
  retestId: FindingRetestId,
  verdict: FindingRetestVerdict,
  note: Schema.optional(Schema.String.check(Schema.isMaxLength(8_000))),
});
export type FindingRetestVerdictInput = typeof FindingRetestVerdictInput.Type;

export const FindingRetest = Schema.Struct({
  id: FindingRetestId,
  findingId: FindingId,
  assessmentId: Schema.NullOr(AssessmentId),
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  status: FindingRetestStatus,
  verdict: Schema.NullOr(FindingRetestVerdict),
  note: Schema.NullOr(Schema.String),
  startedAt: IsoDateTime,
  finishedAt: Schema.NullOr(IsoDateTime),
  error: Schema.NullOr(Schema.String),
});
export type FindingRetest = typeof FindingRetest.Type;
export const FindingRetestVerdictResult = Schema.Struct({
  retest: FindingRetest,
  /** The finding's status after the verdict; it changes only on `fixed` from a completed retest. */
  findingStatus: FindingStatus,
});
export type FindingRetestVerdictResult = typeof FindingRetestVerdictResult.Type;
/** Stops a running retest and interrupts its thread. A verdict already recorded is kept. */
export const FindingRetestCancelInput = Schema.Struct({
  projectId: ProjectId,
  findingId: FindingId,
  retestId: FindingRetestId,
});
export type FindingRetestCancelInput = typeof FindingRetestCancelInput.Type;
export const FindingRetestListInput = Schema.Struct({
  projectId: ProjectId,
  findingId: FindingId,
});
export type FindingRetestListInput = typeof FindingRetestListInput.Type;
export const FindingRetestListResult = Schema.Struct({
  retests: Schema.Array(FindingRetest),
});
export type FindingRetestListResult = typeof FindingRetestListResult.Type;

/** Adds a follow-up intent to an assessment, derived from the finding's graph node. */
export const FindingDeepenInput = Schema.Struct({
  projectId: ProjectId,
  findingId: FindingId,
  assessmentId: AssessmentId,
  /** Defaults to a follow-up built from the finding's title and severity. */
  summary: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(4_000))),
  priority: Schema.optional(NonNegativeInt.check(Schema.isLessThanOrEqualTo(10))),
});
export type FindingDeepenInput = typeof FindingDeepenInput.Type;
export const FindingDeepenResult = Schema.Struct({
  assessmentId: AssessmentId,
  intentId: TrimmedNonEmptyString,
  findingNodeId: TrimmedNonEmptyString,
  summary: Schema.String,
  priority: NonNegativeInt,
  /** The assessment had finished and was resumed to work the new intent. */
  revived: Schema.Boolean,
});
export type FindingDeepenResult = typeof FindingDeepenResult.Type;

export const AssessmentReportId = TrimmedNonEmptyString.pipe(Schema.brand("AssessmentReportId"));
export type AssessmentReportId = typeof AssessmentReportId.Type;
export const AssessmentReportFormat = Schema.Literals(["markdown", "json", "csv"]);
export type AssessmentReportFormat = typeof AssessmentReportFormat.Type;
/** Without `assessmentId` the report covers every finding in the project. */
export const AssessmentReportInput = Schema.Struct({
  projectId: ProjectId,
  assessmentId: Schema.optional(AssessmentId),
  format: AssessmentReportFormat,
});
export type AssessmentReportInput = typeof AssessmentReportInput.Type;
export const AssessmentReportSummary = Schema.Struct({
  reportId: AssessmentReportId,
  projectId: ProjectId,
  assessmentId: Schema.NullOr(AssessmentId),
  format: AssessmentReportFormat,
  filename: Schema.String,
  byteLength: NonNegativeInt,
  createdAt: IsoDateTime,
});
export type AssessmentReportSummary = typeof AssessmentReportSummary.Type;
export const AssessmentReportResult = Schema.Struct({
  reportId: AssessmentReportId,
  filename: Schema.String,
  format: AssessmentReportFormat,
  content: Schema.String,
});
export type AssessmentReportResult = typeof AssessmentReportResult.Type;
export const AssessmentReportListInput = Schema.Struct({
  projectId: ProjectId,
  assessmentId: Schema.optional(AssessmentId),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type AssessmentReportListInput = typeof AssessmentReportListInput.Type;
export const AssessmentReportListResult = Schema.Struct({
  reports: Schema.Array(AssessmentReportSummary),
});
export type AssessmentReportListResult = typeof AssessmentReportListResult.Type;
export const AssessmentReportGetInput = Schema.Struct({
  projectId: ProjectId,
  reportId: AssessmentReportId,
});
export type AssessmentReportGetInput = typeof AssessmentReportGetInput.Type;

/** Downloads a report plus one Markdown file per finding and the full bound HTTP exchanges. */
export const AssessmentEvidencePackageInput = Schema.Struct({
  projectId: ProjectId,
  assessmentId: Schema.optional(AssessmentId),
});
export type AssessmentEvidencePackageInput = typeof AssessmentEvidencePackageInput.Type;
export const AssessmentEvidencePackageResult = Schema.Struct({
  filename: Schema.String,
  /** Base64-encoded ZIP. */
  contentBase64: Schema.String,
  byteLength: NonNegativeInt,
  findingCount: NonNegativeInt,
  trafficCount: NonNegativeInt,
  truncated: Schema.Boolean,
});
export type AssessmentEvidencePackageResult = typeof AssessmentEvidencePackageResult.Type;

export class FindingDeliveryError extends Schema.TaggedError<FindingDeliveryError>()(
  "FindingDeliveryError",
  {
    reason: Schema.Literals(["not-found", "conflict", "invalid", "launch-failed", "storage"]),
    detail: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "not-found":
        return "The project, finding, assessment, retest, or report was not found.";
      case "conflict":
        return this.detail ?? "The finding is in a state that does not allow this change.";
      case "invalid":
        return this.detail ?? "The request is not valid.";
      case "launch-failed":
        return "The retest thread could not be started.";
      case "storage":
        return "Finding delivery data could not be saved or loaded.";
    }
  }
}
