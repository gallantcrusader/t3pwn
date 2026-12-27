// oxlint-disable t3code/no-mock-soup-in-tests -- engine start is recorded without provider sessions.
import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type AssessmentTemplateId } from "@t3tools/contracts/assessmentOperations";
import { type NotificationEventType } from "@t3tools/contracts/notification";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import * as ScopeService from "../security/ScopeService.ts";
import * as AssessmentEngine from "./AssessmentEngine.ts";
import * as AssessmentOperations from "./AssessmentOperationsService.ts";
import * as AssessmentService from "./AssessmentService.ts";
import * as EventTriggers from "./EventTriggerService.ts";

const projectId = ProjectId.make("project");
const modelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-haiku-5-5",
};

const harness = () => {
  const started: string[] = [];
  const engine = Layer.mock(AssessmentEngine.AssessmentEngine)({
    start: (input) =>
      Effect.sync(() => {
        started.push(input.assessmentId);
        return { id: input.assessmentId } as never;
      }),
    delete: () => Effect.void,
  });
  const scope = Layer.mock(ScopeService.ScopeService)({});
  const operations = AssessmentOperations.layer.pipe(
    Layer.provideMerge(AssessmentService.layer),
    Layer.provideMerge(scope),
  );
  const layer = EventTriggers.layer.pipe(
    Layer.provideMerge(operations),
    Layer.provideMerge(engine),
    Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
    Layer.provideMerge(NodeCrypto.layer),
  );
  return { started, layer };
};

const setup = Effect.gen(function* () {
  yield* runMigrations();
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Acme', '/acme', '[]', '2026-01-01', '2026-01-01')`;
  return { sql, triggers: yield* EventTriggers.EventTriggerService };
});

const event = (
  sql: SqlClient.SqlClient,
  id: string,
  type: NotificationEventType,
  severity: string | null,
  assessmentId: string | null,
) =>
  sql`INSERT INTO notification_events
    (id, project_id, assessment_id, finding_id, type, severity, snapshot_json, created_at)
    VALUES (${id}, ${projectId}, ${assessmentId}, NULL, ${type}, ${severity},
      '{"title":"Admin panel","assetIds":[]}', '2026-01-01T00:00:00.000Z')`;

describe("EventTriggerService", () => {
  it.effect("starts a templated assessment from a matching event and prevents self-loops", () => {
    const h = harness();
    return Effect.gen(function* () {
      const { sql, triggers } = yield* setup;
      const created = yield* triggers.upsert({
        projectId,
        name: "On finished",
        eventType: "assessment.finished",
        templateId: "builtin-web-application" as AssessmentTemplateId,
        modelSelection,
      });
      expect(created.enabled).toBe(true);
      expect((yield* triggers.list({ projectId })).triggers).toHaveLength(1);

      yield* event(sql, "evt-1", "assessment.finished", null, null);
      expect(yield* triggers.tick).toEqual({ started: 1, skipped: 0, failed: 0 });
      expect(h.started).toHaveLength(1);
      const assessmentId = h.started[0]!;
      const [assessment] = yield* sql<{ title: string; status: string }>`
        SELECT title, status FROM assessments WHERE id = ${assessmentId}`;
      expect(assessment).toMatchObject({ status: "created" });
      expect(assessment!.title).toContain("On finished");

      // An event about the assessment this trigger started is skipped rather than looped.
      yield* event(sql, "evt-2", "assessment.finished", null, assessmentId);
      expect(yield* triggers.tick).toEqual({ started: 0, skipped: 1, failed: 0 });
      expect(h.started).toHaveLength(1);

      yield* triggers.delete(created.id);
      expect((yield* triggers.list({ projectId })).triggers).toEqual([]);
    }).pipe(Effect.provide(h.layer));
  });

  it.effect("honours minimum severity and disabled triggers", () => {
    const h = harness();
    return Effect.gen(function* () {
      const { sql, triggers } = yield* setup;
      yield* triggers.upsert({
        projectId,
        name: "High findings",
        eventType: "finding.created",
        templateId: "builtin-web-application" as AssessmentTemplateId,
        modelSelection,
        minSeverity: "high",
      });
      yield* event(sql, "evt-low", "finding.created", "low", null);
      expect(yield* triggers.tick).toEqual({ started: 0, skipped: 1, failed: 0 });
      yield* event(sql, "evt-high", "finding.created", "high", null);
      expect(yield* triggers.tick).toEqual({ started: 1, skipped: 0, failed: 0 });
      expect(h.started).toHaveLength(1);
    }).pipe(Effect.provide(h.layer));
  });
});
