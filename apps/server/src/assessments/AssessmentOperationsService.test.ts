// oxlint-disable t3code/no-mock-soup-in-tests -- the scope service is doubled with a fixed engagement scope; the assessment services and SQLite are real.
import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { AssessmentId } from "@t3tools/contracts/assessment";
import { AssessmentTemplateId } from "@t3tools/contracts/assessmentOperations";
import { ProjectId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type EngagementScope } from "@t3tools/contracts/engagementScope";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../persistence/Migrations.ts";
import * as ScopeService from "../security/ScopeService.ts";
import { checkScope } from "../security/scopeMatching.ts";
import {
  AssessmentOperationsService,
  buildDigestParagraph,
  layer as operationsLayer,
} from "./AssessmentOperationsService.ts";
import { AssessmentService, layer as assessmentLayer } from "./AssessmentService.ts";

const projectId = ProjectId.make("project-ops");
const otherProjectId = ProjectId.make("project-other");
const at = (minute: number) =>
  `2026-01-01T${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}:00.000Z`;

const engagementScope: EngagementScope = {
  allowedTargets: [
    "example.com",
    "api.example.com",
    "*.corp.example",
    "10.0.0.0/24",
    "192.0.2.7",
    "https://app.example.com/v1",
    "/srv/source",
  ],
};

const scopeLayer = Layer.mock(ScopeService.ScopeService)({
  get: (id) => Effect.succeed(id === projectId ? engagementScope : null),
  check: (_id, target) => Effect.succeed(checkScope(engagementScope, target)),
});

const services = operationsLayer.pipe(
  Layer.provideMerge(assessmentLayer),
  Layer.provide(scopeLayer),
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  Layer.provide(NodeCrypto.layer),
);

const model = (name: string): ModelSelection => ({
  instanceId: ProviderInstanceId.make("codex"),
  model: name,
});

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  for (const id of [projectId, otherProjectId]) {
    yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${id}, ${id}, '/tmp/ops', '{}', ${at(0)}, ${at(0)})`;
  }
});

const insertNode = (input: {
  assessmentId: AssessmentId;
  id: string;
  kind: string;
  state: string;
  summary: string;
  minute: number;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO assessment_nodes
      (id, assessment_id, kind, state, payload_json, priority, created_at, updated_at)
      VALUES (${input.id}, ${input.assessmentId}, ${input.kind}, ${input.state},
        ${JSON.stringify({ summary: input.summary })}, 5, ${at(input.minute)}, ${at(input.minute)})`;
  });

describe("AssessmentOperationsService", () => {
  it.effect("lists built-in and project templates and protects the built-ins", () =>
    Effect.gen(function* () {
      yield* seed;
      const ops = yield* AssessmentOperationsService;
      const builtins = yield* ops.listTemplates({ projectId });
      expect(builtins.templates.map((template) => template.category)).toEqual(
        expect.arrayContaining(["web", "api", "network", "cloud"]),
      );
      expect(builtins.templates.every((template) => template.builtin)).toBe(true);

      const created = yield* ops.createTemplate({
        projectId,
        name: "Mobile banking",
        category: "mobile",
        goalTemplate: "Test the mobile banking app.",
        defaultTags: ["mobile", "pci"],
      });
      expect(created).toMatchObject({
        builtin: false,
        defaultWorkerSlots: 3,
        projectId,
        revision: 1,
      });
      const updated = yield* ops.updateTemplate({ id: created.id, defaultWorkerSlots: 5 });
      expect(updated).toMatchObject({ defaultWorkerSlots: 5, name: "Mobile banking", revision: 2 });

      expect((yield* ops.listTemplates({ projectId })).templates).toHaveLength(5);
      expect((yield* ops.listTemplates({ projectId: otherProjectId })).templates).toHaveLength(4);

      const builtinId = AssessmentTemplateId.make("builtin-web-application");
      const refused = yield* ops.updateTemplate({ id: builtinId, name: "Mine" }).pipe(Effect.flip);
      expect(refused.reason).toBe("invalid");
      expect((yield* ops.deleteTemplate(builtinId).pipe(Effect.flip)).reason).toBe("invalid");

      yield* ops.deleteTemplate(created.id);
      expect((yield* ops.getTemplate(created.id).pipe(Effect.flip)).reason).toBe("not-found");
    }).pipe(Effect.provide(services)),
  );

  it.effect("creates from a template and round-trips tags and category", () =>
    Effect.gen(function* () {
      yield* seed;
      const ops = yield* AssessmentOperationsService;
      const assessments = yield* AssessmentService;
      const created = yield* ops.createFromTemplate({
        templateId: AssessmentTemplateId.make("builtin-api-service"),
        projectId,
        title: "Payments API",
        description: "Quarterly API test",
        tags: ["payments", "api"],
      });
      expect(created).toMatchObject({
        category: "api",
        tags: ["api", "owasp-api-top-10", "payments"],
        workerSlots: 3,
        description: "Quarterly API test",
      });
      expect(created.goal).toContain("Assess the API");
      const overview = yield* assessments.overview(created.id);
      expect(overview.goals).toHaveLength(1);

      const retagged = yield* ops.updateTags({
        assessmentId: created.id,
        tags: ["external", "external", "q4"],
        category: "web",
      });
      expect(retagged).toMatchObject({ category: "web", tags: ["external", "q4"] });
      expect(yield* assessments.get(created.id)).toMatchObject({
        category: "web",
        tags: ["external", "q4"],
      });

      const tooMany = Array.from({ length: 21 }, (_, index) => `tag-${index}`);
      const refused = yield* ops
        .updateTags({ assessmentId: created.id, tags: tooMany })
        .pipe(Effect.flip);
      expect(refused.reason).toBe("invalid");

      const plain = yield* assessments.create({ projectId, title: "Plain", goal: "" });
      expect(plain).toMatchObject({ category: "other", tags: [], archivedAt: null });
    }).pipe(Effect.provide(services)),
  );

  it.effect("keeps template and schedule targets inside the engagement scope", () =>
    Effect.gen(function* () {
      yield* seed;
      const ops = yield* AssessmentOperationsService;
      const assessments = yield* AssessmentService;
      const sql = yield* SqlClient.SqlClient;
      const templateId = AssessmentTemplateId.make("builtin-api-service");
      const scheduledTaskId = ScheduledTaskId.make("task-weekly");
      const create = (targets: ReadonlyArray<string>) =>
        ops.createFromTemplate({
          templateId,
          projectId,
          title: "Scoped",
          description: "",
          targets,
          scheduledTaskId,
        });

      const refused = yield* create(["api.example.com", "outside.test"]).pipe(Effect.flip);
      expect(refused).toMatchObject({ reason: "out-of-scope", target: "outside.test" });
      expect((yield* assessments.list({ projectId })).total).toBe(0);

      const created = yield* create(["*.corp.example", "v2.corp.example"]);
      expect(
        (yield* assessments.listTargets(created.id))
          .map((target) => [target.kind, target.value])
          .sort(),
      ).toEqual([
        ["root_domain", "*.corp.example"],
        ["subdomain", "v2.corp.example"],
      ]);

      expect(yield* ops.scheduledRunActive(scheduledTaskId)).toBe(false);
      yield* sql`UPDATE assessments SET status = 'running' WHERE id = ${created.id}`;
      expect(yield* ops.scheduledRunActive(scheduledTaskId)).toBe(true);

      const schedule = { templateId, revision: 1, targets: ["api.example.com"] };
      yield* ops.checkSchedule({ projectId, assessment: schedule, stored: undefined });
      const stale = { ...schedule, revision: 2 };
      expect(
        yield* ops
          .checkSchedule({ projectId, assessment: stale, stored: undefined })
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "conflict" });
      // An edit that leaves the choice alone survives a template change.
      yield* ops.checkSchedule({ projectId, assessment: stale, stored: stale });
      expect(
        yield* ops
          .checkSchedule({
            projectId,
            assessment: { ...schedule, targets: ["outside.test"] },
            stored: undefined,
          })
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "out-of-scope" });
    }).pipe(Effect.provide(services)),
  );

  it.effect("versions prompt overrides and previews them inside the built prompt", () =>
    Effect.gen(function* () {
      yield* seed;
      const ops = yield* AssessmentOperationsService;
      const assessments = yield* AssessmentService;
      const assessment = yield* assessments.create({
        projectId,
        title: "Prompted",
        goal: "Find auth bypasses.",
      });
      expect(
        yield* ops.getPromptVersion({ assessmentId: assessment.id, kind: "planner" }),
      ).toBeNull();

      const first = yield* ops.upsertPromptVersion({
        assessmentId: assessment.id,
        kind: "planner",
        overrideText: "Prioritize the admin panel.",
      });
      const second = yield* ops.upsertPromptVersion({
        assessmentId: assessment.id,
        kind: "planner",
        overrideText: "Prioritize the billing API.",
      });
      yield* ops.upsertPromptVersion({
        assessmentId: assessment.id,
        kind: "worker",
        overrideText: "Use curl only.",
      });
      expect([first.version, second.version]).toEqual([1, 2]);
      const planner = yield* ops.listPromptVersions({
        assessmentId: assessment.id,
        kind: "planner",
      });
      expect(planner.versions.map((version) => version.version)).toEqual([2, 1]);
      expect(
        (yield* ops.listPromptVersions({ assessmentId: assessment.id })).versions,
      ).toHaveLength(3);
      expect(
        yield* ops.getPromptVersion({ assessmentId: assessment.id, kind: "planner", version: 1 }),
      ).toMatchObject({ overrideText: "Prioritize the admin panel." });

      const preview = yield* ops.previewPrompt({ assessmentId: assessment.id, kind: "planner" });
      expect(preview.version).toBe(2);
      expect(preview.prompt).toContain("Assessment planner · round 1");
      expect(preview.prompt).toContain("Operator prompt override (version 2)");
      expect(preview.prompt).toContain("Prioritize the billing API.");
      expect(preview.prompt.indexOf("Prioritize the billing API.")).toBeLessThan(
        preview.prompt.lastIndexOf("## Finish"),
      );

      const draft = yield* ops.previewPrompt({
        assessmentId: assessment.id,
        kind: "worker",
        overrideText: "Draft rule",
      });
      expect(draft.version).toBe(0);
      expect(draft.prompt).toContain("Assessment worker");
      expect(draft.prompt).toContain("unsaved draft");
      expect(draft.prompt).toContain("Draft rule");

      const missing = yield* ops
        .previewPrompt({ assessmentId: assessment.id, kind: "planner", version: 9 })
        .pipe(Effect.flip);
      expect(missing.reason).toBe("not-found");
    }).pipe(Effect.provide(services)),
  );

  it.effect("validates and stores fallback model chains", () =>
    Effect.gen(function* () {
      yield* seed;
      const ops = yield* AssessmentOperationsService;
      const assessments = yield* AssessmentService;
      const assessment = yield* assessments.create({
        projectId,
        title: "Fallbacks",
        goal: "",
        modelSelection: model("primary"),
      });
      expect(yield* ops.getFallbacks(assessment.id)).toEqual({
        assessmentId: assessment.id,
        planner: [],
        worker: [],
      });
      const updated = yield* ops.updateFallbacks({
        assessmentId: assessment.id,
        planner: [model("backup-a"), model("backup-b")],
      });
      expect(updated.planner.map((entry) => entry.model)).toEqual(["backup-a", "backup-b"]);
      expect(updated.worker).toEqual([]);
      expect((yield* assessments.get(assessment.id)).plannerFallbackModels).toHaveLength(2);

      const duplicate = yield* ops
        .updateFallbacks({ assessmentId: assessment.id, worker: [model("x"), model("x")] })
        .pipe(Effect.flip);
      expect(duplicate.reason).toBe("invalid");
      const primary = yield* ops
        .updateFallbacks({ assessmentId: assessment.id, worker: [model("primary")] })
        .pipe(Effect.flip);
      expect(primary.reason).toBe("invalid");
      const tooLong = yield* ops
        .updateFallbacks({
          assessmentId: assessment.id,
          worker: ["a", "b", "c", "d", "e"].map(model),
        })
        .pipe(Effect.flip);
      expect(tooLong.reason).toBe("invalid");
    }).pipe(Effect.provide(services)),
  );

  it.effect("inherits goals, hints, targets, constraints and classification", () =>
    Effect.gen(function* () {
      yield* seed;
      const ops = yield* AssessmentOperationsService;
      const assessments = yield* AssessmentService;
      const sql = yield* SqlClient.SqlClient;
      const source = yield* ops.createFromTemplate({
        templateId: AssessmentTemplateId.make("builtin-cloud"),
        projectId,
        title: "Cloud Q3",
        description: "",
        tags: ["aws"],
      });
      yield* assessments.addGoals({
        assessmentId: source.id,
        goals: [{ text: "Escalate in IAM" }],
      });
      yield* assessments.addTargets({
        assessmentId: source.id,
        entries: [{ kind: "root_domain", value: "example.com" }],
      });
      yield* insertNode({
        assessmentId: source.id,
        id: "hint-1",
        kind: "hint",
        state: "active",
        summary: "Old S3 bucket",
        minute: 1,
      });
      yield* insertNode({
        assessmentId: source.id,
        id: "intent-1",
        kind: "intent",
        state: "done",
        summary: "Checked buckets",
        minute: 2,
      });
      yield* sql`INSERT INTO assessment_constraints (id, assessment_id, type, text, created_at)
        VALUES ('constraint-1', ${source.id}, 'deny', 'No production writes', ${at(1)})`;

      const child = yield* ops.inherit({
        sourceAssessmentId: source.id,
        title: "Cloud Q4",
        description: "Follow-up",
      });
      expect(child).toMatchObject({
        title: "Cloud Q4",
        description: "Follow-up",
        category: "cloud",
        tags: ["cloud", "aws"],
        goal: source.goal,
      });
      const overview = yield* assessments.overview(child.id);
      expect(overview.goals.map((goal) => goal.summary).toSorted()).toEqual(
        [source.goal, "Escalate in IAM"].toSorted(),
      );
      expect(overview.hints.map((hint) => hint.summary)).toEqual(["Old S3 bucket"]);
      expect(overview.counts.doneIntents).toBe(0);
      expect((yield* assessments.listTargets(child.id)).map((target) => target.value)).toEqual([
        "example.com",
      ]);
      const constraints = yield* sql<{ readonly text: string }>`SELECT text
        FROM assessment_constraints WHERE assessment_id = ${child.id}`;
      expect(constraints.map((row) => row.text)).toEqual(["No production writes"]);
      const inherited = yield* sql<{ readonly n: number }>`SELECT COUNT(*) AS n
        FROM assessment_nodes
        WHERE assessment_id = ${child.id} AND inherited_from_assessment_id = ${source.id}`;
      expect(inherited[0]?.n).toBe(3);
    }).pipe(Effect.provide(services)),
  );

  it.effect("archives, unarchives and exports an assessment", () =>
    Effect.gen(function* () {
      yield* seed;
      const ops = yield* AssessmentOperationsService;
      const assessments = yield* AssessmentService;
      const sql = yield* SqlClient.SqlClient;
      const assessment = yield* assessments.create({
        projectId,
        title: "Export Me!",
        goal: "Map the portal.",
      });
      yield* assessments.recordFact({ assessmentId: assessment.id, summary: "Login at /signin" });
      yield* insertNode({
        assessmentId: assessment.id,
        id: "finding-1",
        kind: "finding",
        state: "open",
        summary: "Open redirect",
        minute: 3,
      });
      yield* sql`INSERT INTO assessment_reports
        (id, project_id, assessment_id, format, filename, content, created_at)
        VALUES ('report-1', ${projectId}, ${assessment.id}, 'markdown', 'report.md', '# hi', ${at(4)})`;

      yield* sql`UPDATE assessments SET status = 'running' WHERE id = ${assessment.id}`;
      expect(
        (yield* ops.archive({ assessmentId: assessment.id, archived: true }).pipe(Effect.flip))
          .reason,
      ).toBe("conflict");
      yield* sql`UPDATE assessments SET status = 'paused' WHERE id = ${assessment.id}`;

      const archived = yield* ops.archive({ assessmentId: assessment.id, archived: true });
      expect(archived.archivedAt).not.toBeNull();
      expect((yield* assessments.list({ projectId, archived: false })).total).toBe(0);
      expect((yield* assessments.list({ projectId, archived: true })).total).toBe(1);
      const exported = yield* ops.exportAssessment(assessment.id);
      expect(exported.filename).toMatch(/^assessment-export-me-\d{4}-\d{2}-\d{2}\.json$/);
      const document = JSON.parse(exported.content);
      expect(document).toMatchObject({
        format: "t3-assessment-export",
        version: 1,
        assessment: { id: assessment.id, title: "Export Me!" },
        truncated: false,
      });
      expect(document.goals).toHaveLength(1);
      expect(document.facts[0].payload.summary).toBe("Login at /signin");
      expect(document.findings[0].id).toBe("finding-1");
      expect(document.reports).toEqual([
        expect.objectContaining({ id: "report-1", filename: "report.md", size: 4 }),
      ]);
      expect(document.coverage.counts).toMatchObject({ targets: 0 });
      expect(document).toHaveProperty("constraints");
      expect(document).toHaveProperty("todos");

      const restored = yield* ops.archive({ assessmentId: assessment.id, archived: false });
      expect(restored.archivedAt).toBeNull();
    }).pipe(Effect.provide(services)),
  );

  it.effect("digests intents and facts that aged out of the planner window", () =>
    Effect.gen(function* () {
      yield* seed;
      const ops = yield* AssessmentOperationsService;
      const assessments = yield* AssessmentService;
      const assessment = yield* assessments.create({ projectId, title: "Digest", goal: "" });
      expect((yield* ops.refreshDigest(assessment.id)).digest).toBeNull();
      for (let index = 0; index < 15; index++) {
        yield* insertNode({
          assessmentId: assessment.id,
          id: `intent-${index}`,
          kind: "intent",
          state: "done",
          summary: `Checked endpoint ${index}`,
          minute: index,
        });
      }
      for (let index = 0; index < 25; index++) {
        yield* insertNode({
          assessmentId: assessment.id,
          id: `fact-${index}`,
          kind: "fact",
          state: "confirmed",
          summary: `Observation ${index}`,
          minute: 100 + index,
        });
      }
      const first = yield* ops.refreshDigest(assessment.id);
      expect(first.digest).toMatchObject({ intentCount: 3, factCount: 5 });
      expect(first.digest?.summary).toContain("Checked endpoint 0");
      expect(first.digest?.summary).not.toContain("Checked endpoint 14");
      expect(first.digest?.coversUntil).toBe(at(104));

      yield* insertNode({
        assessmentId: assessment.id,
        id: "fact-late",
        kind: "fact",
        state: "confirmed",
        summary: "Late observation",
        minute: 200,
      });
      const second = yield* ops.refreshDigest(assessment.id);
      expect(second.digest?.id).toBe(first.digest?.id);
      expect(second.digest?.factCount).toBe(6);
      expect((yield* ops.listDigests(assessment.id)).digests).toHaveLength(1);
    }).pipe(Effect.provide(services)),
  );

  it("keeps the digest paragraph bounded", () => {
    const long = "x".repeat(500);
    const text = buildDigestParagraph(
      Array.from({ length: 200 }, () => ({ state: "done", summary: long })),
      Array.from({ length: 200 }, () => ({ summary: long })),
    );
    expect(text.length).toBeLessThanOrEqual(2_000);
    expect(text).toMatch(/… and \d+ more\.$/);
  });

  it.effect("declares uncovered engagement-scope entries as assessment targets", () =>
    Effect.gen(function* () {
      yield* seed;
      const ops = yield* AssessmentOperationsService;
      const assessments = yield* AssessmentService;
      const assessment = yield* assessments.create({ projectId, title: "Scope", goal: "" });
      yield* assessments.addTargets({
        assessmentId: assessment.id,
        entries: [{ kind: "root_domain", value: "example.com" }],
      });
      const synced = yield* ops.syncScope(assessment.id);
      expect(synced.configured).toBe(true);
      expect(synced.added.map((target) => [target.kind, target.value, target.source])).toEqual([
        ["subdomain", "api.example.com", "auto"],
        ["root_domain", "*.corp.example", "auto"],
        ["cidr", "10.0.0.0/24", "auto"],
        ["ip", "192.0.2.7", "auto"],
        ["asset", "https://app.example.com/v1", "auto"],
      ]);
      expect(synced.skipped.map((entry) => entry.rule)).toEqual(["example.com", "/srv/source"]);
      expect((yield* ops.syncScope(assessment.id)).added).toEqual([]);

      const elsewhere = yield* assessments.create({
        projectId: otherProjectId,
        title: "Unscoped",
        goal: "",
      });
      expect(yield* ops.syncScope(elsewhere.id)).toMatchObject({ configured: false, added: [] });
    }).pipe(Effect.provide(services)),
  );

  it.effect("records one assessment.finished notification when an assessment finishes", () =>
    Effect.gen(function* () {
      yield* seed;
      const assessments = yield* AssessmentService;
      const sql = yield* SqlClient.SqlClient;
      const assessment = yield* assessments.create({ projectId, title: "Notify", goal: "" });
      yield* assessments.control({ id: assessment.id, action: "pause" });
      yield* assessments.control({ id: assessment.id, action: "stop" });
      yield* sql`UPDATE assessments SET status = 'done' WHERE id = ${assessment.id}`;
      const events = yield* sql<{
        readonly type: string;
        readonly project_id: string;
        readonly snapshot_json: string;
      }>`SELECT type, project_id, snapshot_json FROM notification_events
        WHERE assessment_id = ${assessment.id}`;
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: "assessment.finished", project_id: projectId });
      expect(JSON.parse(events[0]!.snapshot_json)).toEqual({
        title: "Notify",
        severity: null,
        status: null,
        assessmentStatus: "stopped",
        assetIds: [],
      });
    }).pipe(Effect.provide(services)),
  );
});
