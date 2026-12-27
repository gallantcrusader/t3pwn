import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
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
  it.effect(
    "keeps suggestions out of shared memory until a person approves them, and undoes a discard",
    () =>
      Effect.gen(function* () {
        yield* seed;
        const learning = yield* LearningService.LearningService;
        const runId = RunId.make("run-suggestions");
        assert.isFalse((yield* learning.settings(projectId)).suggestLessons);
        assert.isFalse(yield* learning.claimSuggestionRun({ projectId, runId }));
        yield* learning.setSettings({ projectId, suggestLessons: true });
        assert.isFalse((yield* learning.settings(otherProjectId)).suggestLessons);
        assert.isTrue(yield* learning.claimSuggestionRun({ projectId, runId }));
        assert.isFalse(yield* learning.claimSuggestionRun({ projectId, runId }));

        yield* learning.record({
          projectId,
          threadId,
          text: "Sessions expire after thirty minutes of inactivity.",
          sources: [source],
        });
        const audit = "The audit log is append-only; rows are never updated.";
        const uploads = "Uploads are scanned before they are stored.";
        const added = yield* learning.addSuggestions({
          projectId,
          threadId,
          runId,
          candidates: [
            { text: "After thirty minutes of inactivity, sessions expire.", sources: [source] },
            { text: audit, sources: [source] },
            { text: audit.toUpperCase(), sources: [source] },
            { text: "Rate limits apply per key.", sources: [{ ...source, file: "../secret" }] },
            { text: uploads, sources: [source] },
          ],
        });
        assert.deepStrictEqual(
          added.map((suggestion) => suggestion.text),
          [audit, uploads],
        );
        const [auditSuggestion, uploadsSuggestion] = added;
        assert.deepStrictEqual((yield* learning.search({ projectId, query: "audit" })).lessons, []);
        const page = yield* learning.listSuggestions({ projectId, limit: 1 });
        assert.strictEqual(page.pendingCount, 2);
        assert.strictEqual(page.suggestions.length, 1);
        const next = yield* learning.listSuggestions({
          projectId,
          limit: 1,
          beforeId: page.nextCursor!,
        });
        assert.isNull(next.nextCursor);
        assert.deepStrictEqual(
          new Set([...page.suggestions, ...next.suggestions].map((suggestion) => suggestion.id)),
          new Set(added.map((suggestion) => suggestion.id)),
        );
        assert.strictEqual(
          (yield* learning
            .approveSuggestion({ projectId: otherProjectId, id: auditSuggestion!.id })
            .pipe(Effect.flip)).reason,
          "suggestion-not-found",
        );

        const approved = yield* learning.approveSuggestion({
          projectId,
          id: auditSuggestion!.id,
          text: "The audit log is append-only.",
        });
        assert.strictEqual(approved.threadId, threadId);
        assert.deepStrictEqual(approved.sources, [source]);
        assert.deepStrictEqual((yield* learning.search({ projectId, query: "audit" })).lessons, [
          approved,
        ]);
        assert.strictEqual(
          (yield* learning
            .approveSuggestion({ projectId, id: auditSuggestion!.id })
            .pipe(Effect.flip)).reason,
          "suggestion-not-found",
        );

        const target = { projectId, id: uploadsSuggestion!.id };
        yield* learning.discardSuggestion(target);
        assert.deepStrictEqual(yield* learning.listSuggestions({ projectId }), {
          suggestions: [],
          nextCursor: null,
          pendingCount: 0,
        });
        assert.deepStrictEqual(
          (yield* learning.listSuggestions({ projectId, status: "discarded" })).suggestions,
          [{ ...uploadsSuggestion!, status: "discarded" }],
        );
        // A discarded suggestion still counts as known, so the next turn does not bring it back.
        assert.deepStrictEqual(
          yield* learning.addSuggestions({
            projectId,
            threadId,
            runId,
            candidates: [{ text: uploads, sources: [source] }],
          }),
          [],
        );
        for (const refused of [
          learning.approveSuggestion(target),
          learning.discardSuggestion(target),
        ]) {
          assert.strictEqual((yield* refused.pipe(Effect.flip)).reason, "suggestion-not-found");
        }
        yield* learning.restoreSuggestion(target);
        assert.strictEqual(
          (yield* learning.restoreSuggestion(target).pipe(Effect.flip)).reason,
          "suggestion-not-found",
        );
        assert.strictEqual((yield* learning.approveSuggestion(target)).text, uploads);
        assert.strictEqual((yield* learning.search({ projectId })).lessons.length, 3);

        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM project_learning_lessons WHERE project_id = ${projectId}`;
      }),
  );

  it.effect(
    "stops claiming runs at the pending cap and keeps only the newest discarded suggestions",
    () =>
      Effect.gen(function* () {
        yield* seed;
        const learning = yield* LearningService.LearningService;
        yield* learning.setSettings({ projectId, suggestLessons: true });
        const added = yield* learning.addSuggestions({
          projectId,
          threadId,
          runId: RunId.make("run-cap"),
          candidates: Array.from(
            { length: LearningService.MAX_PENDING_SUGGESTIONS },
            (_, index) => ({
              text: `fact${index}a fact${index}b fact${index}c`,
              sources: [source],
            }),
          ),
        });
        assert.strictEqual(added.length, LearningService.MAX_PENDING_SUGGESTIONS);
        assert.isFalse(
          yield* learning.claimSuggestionRun({ projectId, runId: RunId.make("run-over-cap") }),
        );
        const discarded = added.slice(0, LearningService.MAX_DISCARDED_SUGGESTIONS + 1);
        for (const suggestion of discarded) {
          yield* TestClock.adjust("1 second");
          yield* learning.discardSuggestion({ projectId, id: suggestion.id });
        }
        assert.deepStrictEqual(
          new Set(
            (yield* learning.listSuggestions({ projectId, status: "discarded" })).suggestions.map(
              (suggestion) => suggestion.id,
            ),
          ),
          new Set(discarded.slice(1).map((suggestion) => suggestion.id)),
        );
        assert.isTrue(
          yield* learning.claimSuggestionRun({ projectId, runId: RunId.make("run-under-cap") }),
        );
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM project_learning_suggestions WHERE project_id = ${projectId}`;
        yield* learning.setSettings({ projectId, suggestLessons: false });
      }),
  );
});
