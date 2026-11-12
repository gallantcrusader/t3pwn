import {
  LearningError,
  LearningLesson,
  type LearningSearchInput,
  type LearningRecordInput,
  type LearningEditInput,
  type LearningDeleteInput,
  type SecuritySkillSetInput,
  type ProjectId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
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
  }
>()("t3/learning/LearningService") {}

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
const storage = (cause: unknown) => new LearningError({ reason: "storage", cause });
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
  return LearningService.of({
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
