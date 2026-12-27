import {
  LearningError,
  LearningLesson,
  LearningSuggestion,
  type LearningSearchInput,
  type LearningRecordInput,
  type LearningEditInput,
  type LearningDeleteInput,
  type LearningSettings,
  type LearningSettingsSetInput,
  type LearningSuggestionApproveInput,
  type LearningSuggestionTargetInput,
  type LearningSuggestionsListInput,
  type LearningSuggestionsListResult,
  type SecuritySkillSetInput,
} from "@t3tools/contracts/learning";
import { type ProjectId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { SECURITY_SKILLS } from "./securitySkills.ts";

export class LearningService extends Context.Service<
  LearningService,
  {
    readonly search: (
      input: LearningSearchInput,
    ) => Effect.Effect<
      { readonly lessons: readonly LearningLesson[]; readonly nextCursor: string | null },
      LearningError
    >;
    readonly record: (input: LearningRecordInput) => Effect.Effect<LearningLesson, LearningError>;
    readonly edit: (input: LearningEditInput) => Effect.Effect<LearningLesson, LearningError>;
    readonly delete: (input: LearningDeleteInput) => Effect.Effect<void, LearningError>;
    readonly skills: (projectId: ProjectId) => Effect.Effect<
      readonly {
        readonly id: string;
        readonly name: string;
        readonly description: string;
        readonly enabled: boolean;
      }[],
      LearningError
    >;
    readonly setSkill: (input: SecuritySkillSetInput) => Effect.Effect<void, LearningError>;
    readonly loadSkill: (input: {
      readonly projectId: ProjectId;
      readonly id: string;
      readonly enabledOnly?: boolean;
    }) => Effect.Effect<{ readonly content: string }, LearningError>;
    readonly settings: (projectId: ProjectId) => Effect.Effect<LearningSettings, LearningError>;
    readonly setSettings: (input: LearningSettingsSetInput) => Effect.Effect<void, LearningError>;
    readonly listSuggestions: (
      input: LearningSuggestionsListInput,
    ) => Effect.Effect<LearningSuggestionsListResult, LearningError>;
    /** Moves a pending suggestion into shared memory, where agents can search it. */
    readonly approveSuggestion: (
      input: LearningSuggestionApproveInput,
    ) => Effect.Effect<LearningLesson, LearningError>;
    readonly discardSuggestion: (
      input: LearningSuggestionTargetInput,
    ) => Effect.Effect<void, LearningError>;
    readonly restoreSuggestion: (
      input: LearningSuggestionTargetInput,
    ) => Effect.Effect<void, LearningError>;
    /**
     * True once per run, and only while the project opted in and has room for more suggestions.
     * The caller generates suggestions only after a true answer.
     */
    readonly claimSuggestionRun: (input: {
      readonly projectId: ProjectId;
      readonly runId: RunId;
    }) => Effect.Effect<boolean, LearningError>;
    /** Texts of the project's newest lessons and suggestions, discarded ones included. */
    readonly knownLessonTexts: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<string>, LearningError>;
    /** Stores the candidates no known lesson or suggestion already covers, as pending. */
    readonly addSuggestions: (input: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly candidates: ReadonlyArray<Pick<LearningRecordInput, "text" | "sources">>;
    }) => Effect.Effect<ReadonlyArray<LearningSuggestion>, LearningError>;
  }
>()("t3/learning/LearningService") {}

/** Unreviewed suggestions a project may hold; turns stop producing more at this count. */
export const MAX_PENDING_SUGGESTIONS = 50;
/** Discarded suggestions kept per project so a discard can be undone. */
export const MAX_DISCARDED_SUGGESTIONS = 10;
const KNOWN_LESSON_LIMIT = 200;
const SUGGESTION_RUN_RETENTION = Duration.days(30);

const lessonWords = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean),
  );
/** Same words in any order, or nearly so: a reworded copy is still a duplicate. */
function isDuplicateLesson(text: string, known: ReadonlyArray<string>): boolean {
  const words = lessonWords(text);
  if (words.size === 0) return true;
  return known.some((other) => {
    const otherWords = lessonWords(other);
    let shared = 0;
    for (const word of words) if (otherWords.has(word)) shared++;
    return shared / (words.size + otherWords.size - shared) >= 0.8;
  });
}

const StoredLesson = Schema.Struct({
  id: Schema.String,
  project_id: Schema.String,
  thread_id: Schema.String,
  text: Schema.String,
  sources_json: Schema.String,
  created_at: Schema.String,
});
const SourcesJson = Schema.fromJsonString(LearningLesson.fields.sources);
const decodeSources = Schema.decodeEffect(SourcesJson);
const encodeSources = Schema.encodeEffect(SourcesJson);
const decodeLearningLesson = Schema.decodeEffect(LearningLesson);
const decodeLesson = Effect.fn("LearningService.decodeLesson")(function* (
  row: typeof StoredLesson.Type,
) {
  const sources = yield* decodeSources(row.sources_json);
  return yield* decodeLearningLesson({
    id: row.id,
    projectId: row.project_id,
    threadId: row.thread_id,
    text: row.text,
    sources,
    createdAt: row.created_at,
  });
});
const StoredSuggestion = Schema.Struct({
  ...StoredLesson.fields,
  status: LearningSuggestion.fields.status,
});
const decodeLearningSuggestion = Schema.decodeEffect(LearningSuggestion);
const decodeSuggestion = Effect.fn("LearningService.decodeSuggestion")(function* (
  row: typeof StoredSuggestion.Type,
) {
  const sources = yield* decodeSources(row.sources_json);
  return yield* decodeLearningSuggestion({
    id: row.id,
    projectId: row.project_id,
    threadId: row.thread_id,
    text: row.text,
    sources,
    status: row.status,
    createdAt: row.created_at,
  });
});
const storage = (cause: unknown) => new LearningError({ reason: "storage", cause });
const isLearningError = Schema.is(LearningError);
const validSources = (sources: LearningRecordInput["sources"]) =>
  sources.length > 0 &&
  sources.length <= 32 &&
  sources.every(
    (source) =>
      source.file.length > 0 &&
      !/^(?:[\\/]|[a-zA-Z]:)/.test(source.file) &&
      !source.file.split(/[\\/]/).includes("..") &&
      !source.file.includes("\0") &&
      Number.isInteger(source.startLine) &&
      Number.isInteger(source.endLine) &&
      source.startLine > 0 &&
      source.endLine >= source.startLine,
  );

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const assertProject = Effect.fn("LearningService.assertProject")(function* (
    projectId: ProjectId,
  ) {
    const rows =
      yield* sql`SELECT project_id FROM projection_projects WHERE project_id = ${projectId} AND deleted_at IS NULL`.pipe(
        Effect.mapError(storage),
      );
    if (rows.length === 0) return yield* new LearningError({ reason: "project-not-found" });
  });
  const skills = Effect.fn("LearningService.skills")(function* (projectId: ProjectId) {
    yield* assertProject(projectId);
    const rows = yield* sql<{
      skill_id: string;
      enabled: number;
    }>`SELECT skill_id, enabled FROM project_security_skills WHERE project_id = ${projectId}`.pipe(
      Effect.mapError(storage),
    );
    const enabled = new Set(rows.filter((row) => row.enabled === 1).map((row) => row.skill_id));
    return SECURITY_SKILLS.map(({ id, name, description }) => ({
      id,
      name,
      description,
      enabled: enabled.has(id),
    }));
  });
  const settings = Effect.fn("LearningService.settings")(function* (projectId: ProjectId) {
    yield* assertProject(projectId);
    const rows = yield* sql<{
      suggest_lessons: number;
    }>`SELECT suggest_lessons FROM project_learning_settings WHERE project_id = ${projectId}`.pipe(
      Effect.mapError(storage),
    );
    return { suggestLessons: rows[0]?.suggest_lessons === 1 };
  });
  const pendingSuggestionCount = (projectId: ProjectId) =>
    sql<{
      count: number;
    }>`SELECT COUNT(*) AS count FROM project_learning_suggestions WHERE project_id = ${projectId} AND status = 'pending'`.pipe(
      Effect.map((rows) => rows[0]?.count ?? 0),
      Effect.mapError(storage),
    );
  const knownLessonTexts = Effect.fn("LearningService.knownLessonTexts")(function* (
    projectId: ProjectId,
  ) {
    const rows = yield* sql<{ text: string }>`SELECT text FROM (
        SELECT text, id FROM project_learning_lessons WHERE project_id = ${projectId}
        UNION ALL
        SELECT text, id FROM project_learning_suggestions WHERE project_id = ${projectId}
      ) ORDER BY id DESC LIMIT ${KNOWN_LESSON_LIMIT}`.pipe(Effect.mapError(storage));
    return rows.map((row) => row.text);
  });
  return LearningService.of({
    settings,
    setSettings: Effect.fn("LearningService.setSettings")(function* (input) {
      yield* assertProject(input.projectId);
      yield* sql`INSERT INTO project_learning_settings (project_id, suggest_lessons) VALUES (${input.projectId}, ${input.suggestLessons ? 1 : 0})
        ON CONFLICT(project_id) DO UPDATE SET suggest_lessons = excluded.suggest_lessons`.pipe(
        Effect.mapError(storage),
      );
    }),
    listSuggestions: Effect.fn("LearningService.listSuggestions")(function* (input) {
      yield* assertProject(input.projectId);
      const limit = Math.max(1, Math.min(50, input.limit ?? 20));
      const rows = yield* sql<
        typeof StoredSuggestion.Type
      >`SELECT * FROM project_learning_suggestions
        WHERE project_id = ${input.projectId} AND status = ${input.status ?? "pending"}
        AND (${input.beforeId ?? null} IS NULL OR id < ${input.beforeId ?? null})
        ORDER BY id DESC LIMIT ${limit + 1}`.pipe(Effect.mapError(storage));
      const suggestions = yield* Effect.forEach(rows.slice(0, limit), (row) =>
        decodeSuggestion(row).pipe(Effect.mapError(storage)),
      );
      return {
        suggestions,
        nextCursor: rows.length > limit ? suggestions.at(-1)!.id : null,
        pendingCount: yield* pendingSuggestionCount(input.projectId),
      };
    }),
    approveSuggestion: Effect.fn("LearningService.approveSuggestion")(function* (input) {
      yield* assertProject(input.projectId);
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      const id = `${createdAt}:${yield* random.uuidV4()}`;
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const rows = yield* sql<
              typeof StoredSuggestion.Type
            >`DELETE FROM project_learning_suggestions
              WHERE id = ${input.id} AND project_id = ${input.projectId} AND status = 'pending' RETURNING *`;
            const row = rows[0];
            if (row === undefined)
              return yield* new LearningError({ reason: "suggestion-not-found" });
            const lesson = yield* decodeLesson({
              ...row,
              id,
              text: input.text ?? row.text,
              created_at: createdAt,
            });
            yield* sql`INSERT INTO project_learning_lessons (id, project_id, thread_id, text, sources_json, created_at)
              VALUES (${lesson.id}, ${lesson.projectId}, ${lesson.threadId}, ${lesson.text}, ${row.sources_json}, ${createdAt})`;
            return lesson;
          }),
        )
        .pipe(Effect.mapError((error) => (isLearningError(error) ? error : storage(error))));
    }),
    discardSuggestion: Effect.fn("LearningService.discardSuggestion")(function* (input) {
      yield* assertProject(input.projectId);
      const discardedAt = DateTime.formatIso(yield* DateTime.now);
      const rows =
        yield* sql`UPDATE project_learning_suggestions SET status = 'discarded', discarded_at = ${discardedAt}
        WHERE id = ${input.id} AND project_id = ${input.projectId} AND status = 'pending' RETURNING id`.pipe(
          Effect.mapError(storage),
        );
      if (rows.length === 0) return yield* new LearningError({ reason: "suggestion-not-found" });
      yield* sql`DELETE FROM project_learning_suggestions
        WHERE project_id = ${input.projectId} AND status = 'discarded' AND id NOT IN (
          SELECT id FROM project_learning_suggestions
          WHERE project_id = ${input.projectId} AND status = 'discarded'
          ORDER BY discarded_at DESC, id DESC LIMIT ${MAX_DISCARDED_SUGGESTIONS}
        )`.pipe(Effect.mapError(storage));
    }),
    restoreSuggestion: Effect.fn("LearningService.restoreSuggestion")(function* (input) {
      yield* assertProject(input.projectId);
      const rows =
        yield* sql`UPDATE project_learning_suggestions SET status = 'pending', discarded_at = NULL
        WHERE id = ${input.id} AND project_id = ${input.projectId} AND status = 'discarded' RETURNING id`.pipe(
          Effect.mapError(storage),
        );
      if (rows.length === 0) return yield* new LearningError({ reason: "suggestion-not-found" });
    }),
    claimSuggestionRun: Effect.fn("LearningService.claimSuggestionRun")(function* (input) {
      if (!(yield* settings(input.projectId)).suggestLessons) return false;
      const now = yield* DateTime.now;
      yield* sql`DELETE FROM project_learning_suggestion_runs
        WHERE created_at < ${DateTime.formatIso(DateTime.subtractDuration(now, SUGGESTION_RUN_RETENTION))}`.pipe(
        Effect.mapError(storage),
      );
      const claimed =
        yield* sql`INSERT OR IGNORE INTO project_learning_suggestion_runs (run_id, project_id, created_at)
        VALUES (${input.runId}, ${input.projectId}, ${DateTime.formatIso(now)}) RETURNING run_id`.pipe(
          Effect.mapError(storage),
        );
      return (
        claimed.length > 0 &&
        (yield* pendingSuggestionCount(input.projectId)) < MAX_PENDING_SUGGESTIONS
      );
    }),
    knownLessonTexts,
    addSuggestions: Effect.fn("LearningService.addSuggestions")(function* (input) {
      yield* assertProject(input.projectId);
      const known = [...(yield* knownLessonTexts(input.projectId))];
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      const added: LearningSuggestion[] = [];
      for (const candidate of input.candidates) {
        const text = candidate.text.trim();
        if (text.length > 8000 || !validSources(candidate.sources)) continue;
        if (isDuplicateLesson(text, known)) continue;
        const suggestion = yield* decodeLearningSuggestion({
          id: `${createdAt}:${yield* random.uuidV4()}`,
          projectId: input.projectId,
          threadId: input.threadId,
          text,
          sources: candidate.sources,
          status: "pending",
          createdAt,
        }).pipe(Effect.mapError(storage));
        const sourcesJson = yield* encodeSources(suggestion.sources).pipe(Effect.mapError(storage));
        yield* sql`INSERT INTO project_learning_suggestions (id, project_id, thread_id, run_id, text, sources_json, status, created_at)
          VALUES (${suggestion.id}, ${suggestion.projectId}, ${suggestion.threadId}, ${input.runId}, ${suggestion.text}, ${sourcesJson}, 'pending', ${createdAt})`.pipe(
          Effect.mapError(storage),
        );
        known.push(text);
        added.push(suggestion);
      }
      return added;
    }),
    search: Effect.fn("LearningService.search")(function* (input) {
      yield* assertProject(input.projectId);
      const limit = Math.max(1, Math.min(50, input.limit ?? 20));
      const query = input.query?.trim() ?? "";
      const rows = yield* sql<typeof StoredLesson.Type>`SELECT * FROM project_learning_lessons
        WHERE project_id = ${input.projectId}
        AND (${input.beforeId ?? null} IS NULL OR id < ${input.beforeId ?? null})
        AND (${query} = '' OR instr(lower(text), lower(${query})) > 0 OR instr(lower(sources_json), lower(${query})) > 0)
        ORDER BY id DESC LIMIT ${limit + 1}`.pipe(Effect.mapError(storage));
      const lessons = yield* Effect.forEach(rows.slice(0, limit), (row) =>
        decodeLesson(row).pipe(Effect.mapError(storage)),
      );
      return { lessons, nextCursor: rows.length > limit ? lessons.at(-1)!.id : null };
    }),
    record: Effect.fn("LearningService.record")(function* (input) {
      yield* assertProject(input.projectId);
      if (!validSources(input.sources))
        return yield* new LearningError({ reason: "invalid-source" });
      const threads =
        yield* sql`SELECT thread_id FROM orchestration_v2_projection_threads WHERE thread_id = ${input.threadId} AND project_id = ${input.projectId} AND deleted_at IS NULL`.pipe(
          Effect.mapError(storage),
        );
      if (threads.length === 0)
        return yield* new LearningError({ reason: "thread-not-in-project" });
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      const lesson = yield* decodeLearningLesson({
        ...input,
        id: `${createdAt}:${yield* random.uuidV4()}`,
        createdAt,
      }).pipe(Effect.mapError(storage));
      const sourcesJson = yield* encodeSources(lesson.sources).pipe(Effect.mapError(storage));
      yield* sql`INSERT INTO project_learning_lessons (id, project_id, thread_id, text, sources_json, created_at)
        VALUES (${lesson.id}, ${lesson.projectId}, ${lesson.threadId}, ${lesson.text}, ${sourcesJson}, ${createdAt})`.pipe(
        Effect.mapError(storage),
      );
      return lesson;
    }),
    edit: Effect.fn("LearningService.edit")(function* (input) {
      yield* assertProject(input.projectId);
      if (!validSources(input.sources))
        return yield* new LearningError({ reason: "invalid-source" });
      const text = input.text.trim();
      if (text.length === 0 || text.length > 8000)
        return yield* new LearningError({ reason: "invalid-source" });
      const sourcesJson = yield* encodeSources(input.sources).pipe(Effect.mapError(storage));
      const rows = yield* sql<
        typeof StoredLesson.Type
      >`UPDATE project_learning_lessons SET text = ${text}, sources_json = ${sourcesJson}
        WHERE id = ${input.id} AND project_id = ${input.projectId} RETURNING *`.pipe(
        Effect.mapError(storage),
      );
      if (rows.length === 0) return yield* new LearningError({ reason: "lesson-not-found" });
      return yield* decodeLesson(rows[0]!).pipe(Effect.mapError(storage));
    }),
    delete: Effect.fn("LearningService.delete")(function* (input) {
      yield* assertProject(input.projectId);
      yield* sql`DELETE FROM project_learning_lessons WHERE id = ${input.id} AND project_id = ${input.projectId}`.pipe(
        Effect.mapError(storage),
      );
    }),
    skills,
    setSkill: Effect.fn("LearningService.setSkill")(function* (input) {
      yield* assertProject(input.projectId);
      if (!SECURITY_SKILLS.some((skill) => skill.id === input.id))
        return yield* new LearningError({ reason: "skill-not-found" });
      yield* sql`INSERT INTO project_security_skills (project_id, skill_id, enabled) VALUES (${input.projectId}, ${input.id}, ${input.enabled ? 1 : 0})
        ON CONFLICT(project_id, skill_id) DO UPDATE SET enabled = excluded.enabled`.pipe(
        Effect.mapError(storage),
      );
    }),
    loadSkill: Effect.fn("LearningService.loadSkill")(function* (input) {
      const available = yield* skills(input.projectId);
      const skill = SECURITY_SKILLS.find((skill) => skill.id === input.id);
      if (
        !skill ||
        (input.enabledOnly && !available.some((entry) => entry.id === input.id && entry.enabled))
      )
        return yield* new LearningError({ reason: "skill-not-found" });
      return { content: skill.content };
    }),
  });
});
export const layer = Layer.effect(LearningService, make);
