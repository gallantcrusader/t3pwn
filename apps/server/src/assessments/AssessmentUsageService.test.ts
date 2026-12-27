import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { AssessmentId } from "@t3tools/contracts/assessment";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import { AssessmentUsageService, layer as usageLayer } from "./AssessmentUsageService.ts";

const projectId = ProjectId.make("project-usage");
const assessmentId = AssessmentId.make("assessment-usage");

const layer = usageLayer.pipe(
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  Layer.provide(NodeCrypto.layer),
);

const setup = Effect.gen(function* () {
  yield* runMigrations();
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects
    (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Usage', '/tmp/usage', '[]', '2026-01-01', '2026-01-01')`;
  yield* sql`INSERT INTO assessments
    (id, project_id, title, planner_thread_id, control_thread_id, created_at, updated_at)
    VALUES (${assessmentId}, ${projectId}, 'Usage', 'planner', NULL, '2026-01-01', '2026-01-01')`;
  yield* sql`INSERT INTO assessment_runs
    (id, assessment_id, thread_id, status, started_at)
    VALUES ('run-1', ${assessmentId}, 'worker', 'completed', '2026-01-01')`;
  const turn = (id: string, thread: string, ordinal: number, payload: unknown) =>
    sql`INSERT INTO orchestration_v2_projection_provider_turns
      (provider_turn_id, thread_id, provider_thread_id, node_id, ordinal, status, started_at, payload_json)
      VALUES (${id}, ${thread}, ${thread}, 'node', ${ordinal}, 'completed', '2026-01-01', ${JSON.stringify(payload)})`;
  yield* turn("turn-1", "planner", 1, {
    model: "model-a",
    turnTokenUsage: {
      usageStatus: "complete",
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 10,
    },
  });
  yield* turn("turn-2", "worker", 1, {
    model: "model-b",
    turnTokenUsage: { usageStatus: "partial", inputTokens: 50, outputTokens: 5 },
  });
  yield* turn("turn-3", "worker", 2, {
    model: "model-b",
    turnTokenUsage: { usageStatus: "unavailable" },
  });
  yield* turn("turn-4", "worker", 3, { model: "model-b" });
});

describe("AssessmentUsageService", () => {
  it.effect("aggregates provider-turn usage by role and model with completeness", () =>
    Effect.gen(function* () {
      yield* setup;
      const service = yield* AssessmentUsageService;
      const usage = yield* service.get({ assessmentId });
      expect(usage.threadCount).toBe(2);
      expect(usage.turnCount).toBe(4);
      expect(usage.inputTokens).toBe(150);
      expect(usage.outputTokens).toBe(25);
      expect(usage.cachedInputTokens).toBe(10);
      expect(usage.reportedTurns).toBe(1);
      expect(usage.partialTurns).toBe(1);
      expect(usage.unreportedTurns).toBe(2);
      expect(usage.byRole.map((bucket) => [bucket.key, bucket.inputTokens])).toEqual([
        ["planner", 100],
        ["worker", 50],
      ]);
      expect(usage.byModel.map((bucket) => [bucket.key, bucket.unreportedTurns])).toEqual([
        ["model-a", 0],
        ["model-b", 2],
      ]);
      expect(
        (yield* service.get({ assessmentId: AssessmentId.make("missing") }).pipe(Effect.flip))
          .reason,
      ).toBe("not-found");
    }).pipe(Effect.provide(layer)),
  );
});
