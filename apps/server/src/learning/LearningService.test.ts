import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as LearningService from "./LearningService.ts";

const projectId = ProjectId.make("project-learning-test");
const otherProjectId = ProjectId.make("project-learning-other");
const threadId = ThreadId.make("thread-learning-test");
const source = { file: "src/auth.ts", startLine: 10, endLine: 20 };
const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const id of [projectId, otherProjectId]) {
    yield* sql`INSERT OR IGNORE INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${id}, 'Learning', '/home/user/acme', '[]', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`;
  }
  yield* sql`INSERT OR IGNORE INTO orchestration_v2_projection_threads
    (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
    VALUES (${threadId}, ${projectId}, 'Research', 'codex', 'full-access', 'default', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '{}')`;
});

it.layer(
  LearningService.layer.pipe(Layer.provideMerge(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer))),
)("LearningService", (it) => {
  it.effect(
    "persists source-backed lessons, pages literal searches, preserves provenance on edit and isolates projects",
    () =>
      Effect.gen(function* () {
        yield* seed;
        const learning = yield* LearningService.LearningService;
        const first = yield* learning.record({
          projectId,
          threadId,
          text: "Validated JWT audience at the boundary; 100% required.",
          sources: [source],
        });
        const second = yield* learning.record({
          projectId,
          threadId,
          text: "JWT expiry is enforced before authorization.",
          sources: [{ ...source, startLine: 21, endLine: 25 }],
        });
        const page = yield* learning.search({ projectId, query: "JWT", limit: 1 });
        assert.strictEqual(page.lessons.length, 1);
        assert.isNotNull(page.nextCursor);
        const next = yield* learning.search({
          projectId,
          query: "JWT",
          beforeId: page.nextCursor!,
          limit: 1,
        });
        assert.deepStrictEqual(
          new Set([...page.lessons, ...next.lessons].map((lesson) => lesson.id)),
          new Set([first.id, second.id]),
        );
        assert.isNull(next.nextCursor);
        assert.strictEqual(
          (yield* learning.search({ projectId, query: "100%" })).lessons[0]?.id,
          first.id,
        );
        assert.strictEqual(
          (yield* learning.search({ projectId, query: "src/auth.ts" })).lessons.length,
          2,
        );
        assert.deepStrictEqual((yield* learning.search({ projectId: otherProjectId })).lessons, []);
        assert.strictEqual(
          (yield* learning
            .edit({
              projectId: otherProjectId,
              id: first.id,
              text: "Wrong project",
              sources: [source],
            })
            .pipe(Effect.flip)).reason,
          "lesson-not-found",
        );
        yield* learning.delete({ projectId: otherProjectId, id: first.id });
        const edited = yield* learning.edit({
          projectId,
          id: first.id,
          text: "Updated audience constraint",
          sources: [{ ...source, endLine: 30 }],
        });
        assert.strictEqual(edited.createdAt, first.createdAt);
        assert.strictEqual(edited.threadId, threadId);
        assert.strictEqual(edited.sources[0]?.endLine, 30);
        const sql = yield* SqlClient.SqlClient;
        const persisted = yield* sql<{
          text: string;
          thread_id: string;
          sources_json: string;
        }>`SELECT * FROM project_learning_lessons WHERE id = ${first.id}`;
        assert.strictEqual(persisted[0]?.text, edited.text);
        assert.strictEqual(persisted[0]?.thread_id, threadId);
        yield* learning.delete({ projectId, id: first.id });
        yield* learning.delete({ projectId, id: second.id });
        assert.deepStrictEqual((yield* learning.search({ projectId })).lessons, []);
      }),
  );

  it.effect("rejects unrelated threads, deleted projects and invalid source paths and ranges", () =>
    Effect.gen(function* () {
      yield* seed;
      const learning = yield* LearningService.LearningService;
      const input = { projectId, threadId, text: "Boundary validation", sources: [source] };
      assert.strictEqual(
        (yield* learning.record({ ...input, projectId: otherProjectId }).pipe(Effect.flip)).reason,
        "thread-not-in-project",
      );
      for (const file of [
        "../secret",
        "/etc/passwd",
        "C:\\secret",
        "\\\\host\\share",
        "src/../../secret",
      ]) {
        assert.strictEqual(
          (yield* learning.record({ ...input, sources: [{ ...source, file }] }).pipe(Effect.flip))
            .reason,
          "invalid-source",
        );
      }
      assert.strictEqual(
        (yield* learning
          .record({ ...input, sources: [{ ...source, startLine: 22 }] })
          .pipe(Effect.flip)).reason,
        "invalid-source",
      );
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE projection_projects SET deleted_at = '2026-01-02T00:00:00.000Z' WHERE project_id = ${otherProjectId}`;
      assert.strictEqual(
        (yield* learning.search({ projectId: otherProjectId }).pipe(Effect.flip)).reason,
        "project-not-found",
      );
      yield* sql`UPDATE projection_projects SET deleted_at = NULL WHERE project_id = ${otherProjectId}`;
    }),
  );

  it.effect("keeps skill selection per project and revokes loading immediately when disabled", () =>
    Effect.gen(function* () {
      yield* seed;
      const learning = yield* LearningService.LearningService;
      const id = "project-learning";
      assert.isTrue((yield* learning.skills(projectId)).every((skill) => !skill.enabled));
      assert.strictEqual(
        (yield* learning.loadSkill({ projectId, id, enabledOnly: true }).pipe(Effect.flip)).reason,
        "skill-not-found",
      );
      yield* learning.setSkill({ projectId, id, enabled: true });
      assert.include(
        (yield* learning.loadSkill({ projectId, id, enabledOnly: true })).content,
        "t3_learning_search",
      );
      assert.isFalse(
        (yield* learning.skills(otherProjectId)).find((skill) => skill.id === id)!.enabled,
      );
      yield* learning.setSkill({ projectId, id, enabled: false });
      assert.strictEqual(
        (yield* learning.loadSkill({ projectId, id, enabledOnly: true }).pipe(Effect.flip)).reason,
        "skill-not-found",
      );
      assert.include((yield* learning.loadSkill({ projectId, id })).content, "t3_learning_record");
    }),
  );
});
