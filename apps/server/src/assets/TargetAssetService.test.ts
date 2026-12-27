// oxlint-disable t3code/no-mock-soup-in-tests -- These suites double provider/thread/network services while running the tested service on real SQLite; Story.make would require unrelated runtime layers.
import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { AssessmentId } from "@t3tools/contracts/assessment";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../persistence/Migrations.ts";
import { TargetAssetService, layer as targetAssetLayer } from "./TargetAssetService.ts";
import { AssessmentService, layer as assessmentLayer } from "../assessments/AssessmentService.ts";
import * as ScopeService from "../security/ScopeService.ts";

const projectId = ProjectId.make("project-assets");
const database = NodeSqliteClient.layer({ filename: ":memory:" });
const assetServices = targetAssetLayer.pipe(
  Layer.provideMerge(database),
  Layer.provide(NodeCrypto.layer),
);
const assessmentServices = assessmentLayer.pipe(
  Layer.provideMerge(database),
  Layer.provide(NodeCrypto.layer),
);
const combinedServices = Layer.merge(targetAssetLayer, assessmentLayer).pipe(
  Layer.provideMerge(database),
  Layer.provide(NodeCrypto.layer),
);

const seedProject = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Assets', '/tmp/assets', '{}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`;
});

describe("TargetAssetService", () => {
  it.effect("dedupes a root domain and merges discovered metadata", () =>
    Effect.gen(function* () {
      yield* seedProject;
      const assets = yield* TargetAssetService;
      const [first] = yield* assets.upsert({
        projectId,
        assets: [{ type: "root_domain", domain: "example.com", boundDomains: ["www.example.com"] }],
      });
      expect(first?.domain).toBe("example.com");

      const [second] = yield* assets.upsert({
        projectId,
        assets: [
          {
            type: "root_domain",
            domain: "example.com",
            boundDomains: ["api.example.com", "www.example.com"],
          },
        ],
      });
      expect(second?.id).toBe(first?.id);
      expect(second?.boundDomains).toEqual(["www.example.com", "api.example.com"]);

      const listed = yield* assets.list({ projectId });
      expect(listed.total).toBe(1);
      expect(listed.assets).toHaveLength(1);
    }).pipe(Effect.provide(assetServices)),
  );

  it.effect("lists assets by query and type", () =>
    Effect.gen(function* () {
      yield* seedProject;
      const assets = yield* TargetAssetService;
      yield* assets.upsert({
        projectId,
        assets: [
          { type: "root_domain", domain: "shop.example.com" },
          {
            type: "service",
            serviceType: "http",
            url: "https://shop.example.com/login",
            pageTitle: "Login",
          },
          { type: "app", bundleId: "com.example.shop", appName: "Shop" },
        ],
      });

      const serviceAssets = yield* assets.list({ projectId, type: "service" });
      expect(serviceAssets.total).toBe(1);
      expect(serviceAssets.assets[0]?.url).toBe("https://shop.example.com/login");

      const searched = yield* assets.list({ projectId, query: "Login" });
      expect(searched.total).toBe(1);
      expect(searched.assets[0]?.type).toBe("service");

      const counts = yield* assets.counts({ projectId });
      expect(counts.total).toBe(3);
      expect(counts.byType.service).toBe(1);
      expect(counts.byType.app).toBe(1);
    }).pipe(Effect.provide(assetServices)),
  );

  it.effect("stores an inventory company scope", () =>
    Effect.gen(function* () {
      yield* seedProject;
      const assets = yield* TargetAssetService;
      const company = yield* assets.addCompanyScope({
        company: "Example",
        scope: "example.com\nexample.org\n10.0.0.0/24",
        reason: "test scope",
      });
      expect(company.name).toBe("Example");
      const companies = yield* assets.listCompanies();
      expect(companies.map((entry) => entry.id)).toContain(company.id);
    }).pipe(Effect.provide(assetServices)),
  );
});

describe("AssessmentService", () => {
  it.effect("records a graph and reports an overview", () =>
    Effect.gen(function* () {
      yield* seedProject;
      const assessments = yield* AssessmentService;
      const created = yield* assessments.create({
        projectId,
        title: "External assessment",
        goal: "Find exposed services.",
      });
      expect(created.status).toBe("created");

      yield* assessments.control({ id: created.id, action: "resume" });
      const running = yield* assessments.get(created.id);
      expect(running.status).toBe("running");

      yield* assessments.addTargets({
        assessmentId: created.id,
        entries: [{ kind: "root_domain", value: "example.com" }],
      });
      const intents = yield* assessments.addIntents({
        assessmentId: created.id,
        summaries: ["Check the login page for injection."],
      });
      const fact = yield* assessments.recordFact({
        assessmentId: created.id,
        intentId: intents[0]?.id,
        summary: "The login page reflects the next parameter.",
        confidence: "observed",
      });
      expect(fact.kind).toBe("fact");

      const overview = yield* assessments.overview(created.id);
      expect(overview.assessment.id).toBe(created.id);
      expect(overview.goals).toHaveLength(1);
      expect(overview.openIntents).toHaveLength(1);
      expect(overview.recentFacts).toHaveLength(1);
      expect(overview.counts.facts).toBe(1);
      expect(overview.counts.openIntents).toBe(1);
    }).pipe(Effect.provide(assessmentServices)),
  );

  it.effect("rejects a missing assessment", () =>
    Effect.gen(function* () {
      yield* seedProject;
      const assessments = yield* AssessmentService;
      const missing = yield* assessments.get(AssessmentId.make("missing")).pipe(Effect.flip);
      expect(missing.reason).toBe("not-found");
    }).pipe(Effect.provide(assessmentServices)),
  );
  it.effect("auto-targets discovered assets and reports coverage", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedProject;
      const assessments = yield* AssessmentService;
      const assets = yield* TargetAssetService;
      const created = yield* assessments.create({
        projectId,
        title: "Coverage assessment",
        goal: "Cover the login surface.",
      });
      const [asset] = yield* assets.upsert({
        assessmentId: created.id,
        assets: [{ type: "root_domain", domain: "login.example.com" }],
      });
      expect(asset).toBeDefined();
      const targets = yield* assessments.listTargets(created.id);
      expect(targets.map((target) => [target.kind, target.value, target.source])).toEqual([
        ["asset", "login.example.com", "auto"],
      ]);

      const intents = yield* assessments.addIntents({
        assessmentId: created.id,
        summaries: ["Read the login page."],
        assetIds: [asset!.id],
      });
      yield* assessments.recordFact({
        assessmentId: created.id,
        intentId: intents[0]?.id,
        summary: "The login page loads.",
        assetIds: [asset!.id],
      });
      yield* sql`INSERT INTO project_findings
        (id, project_id, severity, title, status, created_at, description, evidence_json, suggested_fix)
        VALUES ('finding-1', ${projectId}, 'high', 'Login issue', 'open', '2026-01-01T00:00:00.000Z', 'desc', '[]', '')`;
      yield* sql`INSERT INTO finding_assets (finding_id, asset_id) VALUES ('finding-1', ${asset!.id})`;

      const coverage = yield* assessments.coverage(created.id);
      expect(coverage.counts).toMatchObject({
        targets: 1,
        covered: 1,
        uncovered: 0,
        assets: 1,
        facts: 1,
        findings: 1,
      });
      expect(coverage.entries[0]?.findingCount).toBe(1);
    }).pipe(Effect.provide(combinedServices)),
  );

  it.effect("rejects assessment targets outside the engagement scope", () =>
    Effect.gen(function* () {
      yield* seedProject;
      const assessments = yield* AssessmentService;
      const created = yield* assessments.create({
        projectId,
        title: "Scoped assessment",
        goal: "Stay in scope.",
      });
      const outOfScope = yield* assessments
        .addTargets({
          assessmentId: created.id,
          entries: [{ kind: "root_domain", value: "outside.example.com" }],
        })
        .pipe(Effect.flip);
      expect(outOfScope.reason).toBe("out-of-scope");
      expect(outOfScope.target).toBe("outside.example.com");
    }).pipe(
      Effect.provide(
        Layer.merge(
          assessmentServices,
          Layer.mock(ScopeService.ScopeService)({
            check: (_projectId, target) =>
              Effect.succeed({
                allowed: target === "inside.example.com",
                configured: true,
                reason: target === "inside.example.com" ? "In scope." : "Outside scope.",
              }),
          }),
        ),
      ),
    ),
  );
});
