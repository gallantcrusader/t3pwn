import * as Schema from "effect/Schema";
import { ProjectId, ThreadId } from "./baseSchemas.ts";

const LessonText = Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(8000));
export const LearningSourceReference = Schema.Struct({
  file: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
  startLine: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10000000 })),
  endLine: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10000000 })),
}).check(Schema.makeFilter((source) => source.endLine >= source.startLine));
export const LearningLesson = Schema.Struct({
  id: Schema.String,
  projectId: ProjectId,
  threadId: ThreadId,
  text: LessonText,
  sources: Schema.Array(LearningSourceReference).check(Schema.isMaxLength(32)),
  createdAt: Schema.String,
});
export type LearningLesson = typeof LearningLesson.Type;
export const LearningSearchInput = Schema.Struct({
  projectId: ProjectId,
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  beforeId: Schema.optional(Schema.String.check(Schema.isMaxLength(100))),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
});
export type LearningSearchInput = typeof LearningSearchInput.Type;
export const LearningSearchResult = Schema.Struct({
  lessons: Schema.Array(LearningLesson),
  nextCursor: Schema.NullOr(Schema.String),
});
export const LearningRecordInput = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
  text: LessonText,
  sources: Schema.Array(LearningSourceReference).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(32),
  ),
});
export type LearningRecordInput = typeof LearningRecordInput.Type;
export const LearningEditInput = Schema.Struct({
  projectId: ProjectId,
  id: Schema.String.check(Schema.isMaxLength(100)),
  text: LessonText,
  sources: Schema.Array(LearningSourceReference).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(32),
  ),
});
export type LearningEditInput = typeof LearningEditInput.Type;
export const LearningDeleteInput = Schema.Struct({ projectId: ProjectId, id: Schema.String });
export type LearningDeleteInput = typeof LearningDeleteInput.Type;
export const LearningSuggestionStatus = Schema.Literals(["pending", "discarded"]);
export type LearningSuggestionStatus = typeof LearningSuggestionStatus.Type;
/** A lesson proposed from a settled turn. It reaches agents only once a person approves it. */
export const LearningSuggestion = Schema.Struct({
  id: Schema.String,
  projectId: ProjectId,
  threadId: ThreadId,
  text: LessonText,
  sources: Schema.Array(LearningSourceReference).check(Schema.isMaxLength(32)),
  status: LearningSuggestionStatus,
  createdAt: Schema.String,
});
export type LearningSuggestion = typeof LearningSuggestion.Type;
export const LearningSuggestionsListInput = Schema.Struct({
  projectId: ProjectId,
  status: Schema.optional(LearningSuggestionStatus),
  beforeId: Schema.optional(Schema.String.check(Schema.isMaxLength(100))),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
});
export type LearningSuggestionsListInput = typeof LearningSuggestionsListInput.Type;
export const LearningSuggestionsListResult = Schema.Struct({
  suggestions: Schema.Array(LearningSuggestion),
  nextCursor: Schema.NullOr(Schema.String),
  pendingCount: Schema.Int,
});
export type LearningSuggestionsListResult = typeof LearningSuggestionsListResult.Type;
export const LearningSuggestionTargetInput = Schema.Struct({
  projectId: ProjectId,
  id: Schema.String.check(Schema.isMaxLength(100)),
});
export type LearningSuggestionTargetInput = typeof LearningSuggestionTargetInput.Type;
export const LearningSuggestionApproveInput = Schema.Struct({
  ...LearningSuggestionTargetInput.fields,
  /** Replaces the suggested text when the person edited it before approving. */
  text: Schema.optional(LessonText),
});
export type LearningSuggestionApproveInput = typeof LearningSuggestionApproveInput.Type;
export const LearningSettingsInput = Schema.Struct({ projectId: ProjectId });
export const LearningSettings = Schema.Struct({ suggestLessons: Schema.Boolean });
export type LearningSettings = typeof LearningSettings.Type;
export const LearningSettingsSetInput = Schema.Struct({
  projectId: ProjectId,
  suggestLessons: Schema.Boolean,
});
export type LearningSettingsSetInput = typeof LearningSettingsSetInput.Type;
export const SecuritySkillSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  enabled: Schema.Boolean,
});
export const SecuritySkillsInput = Schema.Struct({ projectId: ProjectId });
export const SecuritySkillSetInput = Schema.Struct({
  projectId: ProjectId,
  id: Schema.String,
  enabled: Schema.Boolean,
});
export type SecuritySkillSetInput = typeof SecuritySkillSetInput.Type;
export class LearningError extends Schema.TaggedError<LearningError>()("LearningError", {
  reason: Schema.Literals([
    "storage",
    "project-not-found",
    "thread-not-in-project",
    "lesson-not-found",
    "suggestion-not-found",
    "skill-not-found",
    "invalid-source",
  ]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "storage":
        return "Could not access project learning memory.";
      case "project-not-found":
        return "The project was not found.";
      case "thread-not-in-project":
        return "The source thread does not belong to this project.";
      case "lesson-not-found":
        return "The lesson was not found in this project.";
      case "suggestion-not-found":
        return "The suggested lesson was not found in this project.";
      case "skill-not-found":
        return "The security skill was not found or is disabled.";
      case "invalid-source":
        return "Sources must name project-relative files and valid line ranges.";
    }
  }
}
