import { describe, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import {
  FindingId,
  ProjectId,
  ThreadId,
  TurnId,
  type FindingCreateInput,
} from "@t3tools/contracts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as Findings from "./FindingsService.ts";

const projectId = ProjectId.make("project");
const otherProject = ProjectId.make("other");
const input: FindingCreateInput = {
  projectId,
  severity: "high",
  title: "Unsafe path",
  description: "User input escapes the workspace.",
  evidence: [{ path: "src/files.ts", startLine: 10, endLine: 12, snippet: "readFile(input)" }],
  suggestedFix: "Resolve and check containment.",
};
const database = NodeSqliteClient.layer({ filename: ":memory:" });
const service = Findings.layer.pipe(Layer.provideMerge(database), Layer.provide(NodeCrypto.layer));
const setup = Effect.gen(function* () {
  yield* runMigrations();
  const sql = yield* SqlClient.SqlClient;
  for (const id of [projectId, otherProject]) {
    yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${id}, ${id}, '/acme/app', '[]', '2026-01-01', '2026-01-01')`;
  }
  return yield* Findings.FindingsService;
});

describe("FindingsService", () => {
  it.effect(
    "persists evidence, pages summaries by severity with resolved ones last, reopens and deletes within a project",
    () =>
      Effect.gen(function* () {
        const findings = yield* setup;
        const low = yield* findings.create({ ...input, severity: "low" });
        const high = yield* findings.create(input);
        const critical = yield* findings.create({ ...input, severity: "critical" });
        const page = yield* findings.list({ projectId, limit: 2 });
        expect(page.findings.map((finding) => finding.id)).toEqual([critical.id, high.id]);
        expect(page.nextCursor).toBe(2);
        expect(page.findings[0]).not.toHaveProperty("evidence");
        expect(page.findings[0]).not.toHaveProperty("description");
        expect((yield* findings.list({ projectId, cursor: 2, limit: 2 })).findings).toEqual([low]);
        expect((yield* findings.list({ projectId: otherProject })).findings).toEqual([]);
        expect((yield* findings.get({ projectId, id: high.id })).evidence).toEqual(input.evidence);
        for (const status of [
          "confirmed",
          "fixed",
          "false-positive",
          "wont-fix",
          "open",
        ] as const) {
          yield* findings.updateStatus({ projectId, id: high.id, status });
          expect((yield* findings.get({ projectId, id: high.id })).status).toBe(status);
        }
        yield* findings.updateStatus({ projectId, id: critical.id, status: "fixed" });
        expect((yield* findings.list({ projectId })).findings.map((finding) => finding.id)).toEqual(
          [high.id, low.id, critical.id],
        );
        for (const operation of [
          findings.get({ projectId: otherProject, id: high.id }),
          findings.updateStatus({ projectId: otherProject, id: high.id, status: "fixed" }),
          findings.delete({ projectId: otherProject, id: high.id }),
          findings.get({ projectId, id: FindingId.make("missing") }),
        ])
          expect((yield* operation.pipe(Effect.flip)).reason).toBe("not-found");
        yield* findings.delete({ projectId, id: high.id });
        expect((yield* findings.get({ projectId, id: high.id }).pipe(Effect.flip)).reason).toBe(
          "not-found",
        );
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE projection_projects SET deleted_at = '2026-01-02' WHERE project_id = ${projectId}`;
        expect((yield* findings.list({ projectId }).pipe(Effect.flip)).reason).toBe("not-found");
      }).pipe(Effect.provide(service)),
  );

  it.effect("validates thread and turn provenance and retains it after a thread is removed", () =>
    Effect.gen(function* () {
      const findings = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread");
      const turnId = TurnId.make("run");
      expect((yield* findings.create({ ...input, threadId }).pipe(Effect.flip)).reason).toBe(
        "invalid-reference",
      );
      expect((yield* findings.create({ ...input, turnId }).pipe(Effect.flip)).reason).toBe(
        "invalid-reference",
      );
      yield* sql`INSERT INTO orchestration_v2_projection_threads
      (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
      VALUES (${threadId}, ${projectId}, 'Review', 'codex', 'full-access', 'default', '2026-01-01', '2026-01-01', '{}')`;
      expect(
        (yield* findings.create({ ...input, threadId, turnId }).pipe(Effect.flip)).reason,
      ).toBe("invalid-reference");
      yield* sql`INSERT INTO orchestration_v2_projection_runs
      (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES (${turnId}, ${threadId}, 1, 'codex', 'running', '2026-01-01', '{}')`;
      const finding = yield* findings.create({ ...input, threadId, turnId });
      expect(finding).toMatchObject({ threadId, turnId });
      expect(
        (yield* findings
          .create({ ...input, projectId: otherProject, threadId, turnId })
          .pipe(Effect.flip)).reason,
      ).toBe("invalid-reference");
      yield* sql`DELETE FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}`;
      expect((yield* findings.get({ projectId, id: finding.id })).threadId).toBe(threadId);
    }).pipe(Effect.provide(service)),
  );
});
