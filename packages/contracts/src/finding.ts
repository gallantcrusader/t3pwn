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

export const FindingId = TrimmedNonEmptyString.pipe(Schema.brand("FindingId"));
export type FindingId = typeof FindingId.Type;
export const FindingSeverity = Schema.Literals(["critical", "high", "medium", "low", "info"]);
export const FindingStatus = Schema.Literals([
  "open",
  "confirmed",
  "fixed",
  "false-positive",
  "wont-fix",
]);
export type FindingStatus = typeof FindingStatus.Type;
export const FindingEvidence = Schema.Struct({
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
  startLine: PositiveInt,
  endLine: PositiveInt,
  snippet: Schema.String.check(Schema.isMaxLength(16000)),
}).check(
  Schema.makeFilter((value) => value.endLine >= value.startLine, {
    expected: "endLine at or after startLine",
  }),
);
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
  ...content,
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
});
export type FindingSummary = typeof FindingSummary.Type;
export const Finding = Schema.Struct({ ...FindingSummary.fields, ...content });
export type Finding = typeof Finding.Type;
export const FindingKey = Schema.Struct({ projectId: ProjectId, id: FindingId });
export type FindingKey = typeof FindingKey.Type;
export const FindingUpdateStatusInput = Schema.Struct({
  ...FindingKey.fields,
  status: FindingStatus,
});
export type FindingUpdateStatusInput = typeof FindingUpdateStatusInput.Type;
export const FindingListInput = Schema.Struct({
  projectId: ProjectId,
  cursor: Schema.optional(NonNegativeInt),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type FindingListInput = typeof FindingListInput.Type;
export const FindingListResult = Schema.Struct({
  findings: Schema.Array(FindingSummary),
  nextCursor: Schema.NullOr(NonNegativeInt),
});
export type FindingListResult = typeof FindingListResult.Type;
export class FindingError extends Schema.TaggedError<FindingError>()("FindingError", {
  reason: Schema.Literals(["not-found", "invalid-reference", "storage"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "not-found":
        return "The project or finding was not found.";
      case "invalid-reference":
        return "The finding's thread or turn does not belong to this project.";
      case "storage":
        return "The finding could not be saved or loaded.";
    }
  }
}
