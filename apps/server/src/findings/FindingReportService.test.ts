// oxlint-disable t3code/no-mock-soup-in-tests -- traffic evidence is doubled with fixed bindings; the report service, assessments and SQLite are real.
import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { FindingId, type FindingTrafficBinding } from "@t3tools/contracts/finding";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { TrafficSnapshotId } from "@t3tools/contracts/traffic";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Assessments from "../assessments/AssessmentService.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as TrafficEvidence from "../traffic/TrafficEvidenceService.ts";
import * as Reports from "./FindingReportService.ts";

const projectId = ProjectId.make("project");
const otherProject = ProjectId.make("other");

const binding = (findingId: string): FindingTrafficBinding => ({
  id: "binding-1",
  findingId: FindingId.make(findingId),
  snapshotId: TrafficSnapshotId.make("snap-1"),
  role: "exploit",
  note: "Replayed without a session",
  position: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  snapshot: {
    id: TrafficSnapshotId.make("snap-1"),
    sourceTrafficId: 1 as never,
    capturedAt: 0,
    url: "https://app.example.com/admin",
    method: "GET",
    status: 200,
    contentType: "text/html",
    reqHead:
      "GET /admin HTTP/1.1\r\nHost: app.example.com\r\nAuthorization: Bearer sekrit-token\r\n",
    respHead: "HTTP/1.1 200 OK\r\nSet-Cookie: sid=abc123\r\n",
    reqHash: "",
    respHash: "",
    reqLen: 0,
    respLen: 0,
    reqBodyPreview: "",
    respBodyPreview: "<h1>Admin</h1>",
    reqBodyLen: 0,
    respBodyLen: 14,
    reqBodyTruncated: false,
    respBodyTruncated: false,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
});

const traffic = Layer.mock(TrafficEvidence.TrafficEvidenceService)({
  listForFinding: (input) => Effect.succeed(input.id === "f-critical" ? [binding(input.id)] : []),
});
const layer = Reports.layer.pipe(
  Layer.provideMerge(Assessments.layer),
  Layer.provide(traffic),
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  Layer.provideMerge(NodeCrypto.layer),
);

const insertFinding = Effect.fn("test.insertFinding")(function* (row: {
  readonly id: string;
  readonly severity: string;
  readonly title: string;
  readonly description?: string;
  readonly evidence?: ReadonlyArray<unknown>;
  readonly threadId?: string | null;
  readonly mergedInto?: string | null;
  readonly createdAt?: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO project_findings
    (id, project_id, thread_id, severity, title, status, created_at, description, evidence_json,
      suggested_fix, merged_into)
    VALUES (${row.id}, ${projectId}, ${row.threadId ?? null}, ${row.severity}, ${row.title}, 'open',
      ${row.createdAt ?? "2026-01-01T00:00:00.000Z"}, ${row.description ?? "Details."},
      ${JSON.stringify(row.evidence ?? [])}, 'Fix it.', ${row.mergedInto ?? null})`;
});

const setup = Effect.gen(function* () {
  yield* runMigrations();
  const sql = yield* SqlClient.SqlClient;
  for (const id of [projectId, otherProject])
    yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${id}, ${`Acme ${id}`}, '/acme', '[]', '2026-01-01', '2026-01-01')`;
  yield* sql`INSERT INTO target_assets (id, type, domain, created_at, last_seen, updated_at)
    VALUES ('asset-1', 'subdomain', 'app.example.com', '2026-01-01', '2026-01-01', '2026-01-01')`;
  yield* sql`INSERT INTO project_asset_links (project_id, asset_id, first_seen)
    VALUES (${projectId}, 'asset-1', '2026-01-01')`;
  yield* insertFinding({
    id: "f-low",
    severity: "low",
    title: "Verbose banner",
    threadId: "worker-thread",
  });
  yield* insertFinding({
    id: "f-critical",
    severity: "critical",
    title: "Admin panel without auth",
    description: "x".repeat(7_000),
    evidence: [
      {
        kind: "command",
        command: "curl -i https://app.example.com/admin",
        output: "y".repeat(2_500),
      },
      {
        kind: "source",
        path: "src/admin.ts",
        startLine: 1,
        endLine: 2,
        snippet: "```\nopen()\n```",
      },
    ],
  });
  yield* insertFinding({ id: "f-high", severity: "high", title: 'IDOR, "orders"\nendpoint' });
  yield* insertFinding({
    id: "f-dup",
    severity: "critical",
    title: "Dup",
    mergedInto: "f-critical",
  });
  yield* sql`INSERT INTO finding_assets (finding_id, asset_id) VALUES ('f-critical', 'asset-1')`;
  return yield* Reports.FindingReportService;
});

describe("FindingReportService", () => {
  it.effect("renders bounded Markdown grouped by severity and stores it for download", () =>
    Effect.gen(function* () {
      const reports = yield* setup;
      const report = yield* reports.generate({ projectId, format: "markdown" });
      const md = report.content;
      expect(report.filename).toBe("findings-acme-project-19700101T000000Z.md");
      expect(md).toContain("3 findings.");
      expect(md).toContain("| Critical | 1 |");
      expect(md.indexOf("### Critical (1)")).toBeLessThan(md.indexOf("### High (1)"));
      expect(md.indexOf("### High (1)")).toBeLessThan(md.indexOf("### Low (1)"));
      expect(md).not.toContain("#### 4.");
      expect(md).toContain("**Duplicate reports merged:** 1");
      expect(md).toContain("| app.example.com | subdomain | 1 |");
      expect(md).toContain('IDOR, "orders" endpoint');
      expect(md).toContain("[truncated 1000 chars]");
      expect(md).toContain("[truncated 500 chars]");
      // A snippet holding a fence gets a longer one.
      expect(md).toContain("````text\n```\nopen()\n```\n````");
      expect(md).toContain("Authorization: [redacted]");
      expect(md).toContain("Set-Cookie: [redacted]");
      expect(md).not.toContain("sekrit-token");
      expect(md).toContain("## Methodology");

      const listed = yield* reports.list({ projectId });
      expect(listed.reports).toEqual([
        {
          reportId: report.reportId,
          projectId,
          assessmentId: null,
          format: "markdown",
          filename: report.filename,
          byteLength: Buffer.byteLength(md),
          createdAt: "1970-01-01T00:00:00.000Z",
        },
      ]);
      expect(yield* reports.get({ projectId, reportId: report.reportId })).toEqual(report);
      expect(
        (yield* reports
          .get({ projectId: otherProject, reportId: report.reportId })
          .pipe(Effect.flip)).reason,
      ).toBe("not-found");
      expect((yield* reports.list({ projectId: otherProject })).reports).toEqual([]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("quotes CSV cells and neutralizes spreadsheet formulas", () =>
    Effect.gen(function* () {
      const reports = yield* setup;
      yield* insertFinding({ id: "f-formula", severity: "info", title: '=HYPERLINK("x")' });
      const lines = (yield* reports.generate({ projectId, format: "csv" })).content.split("\r\n");
      expect(lines[0]).toBe(
        "id,severity,status,title,created_at,assets,thread_id,duplicate_count,evidence_count,description,suggested_fix",
      );
      expect(lines.slice(1).map((line) => line.split(",")[0])).toEqual([
        "f-critical",
        "f-high",
        "f-low",
        "f-formula",
        "",
      ]);
      expect(lines[2]).toContain(`"IDOR, ""orders""\nendpoint"`);
      expect(lines.join("\r\n")).toContain(`"'=HYPERLINK(""x"")"`);
      expect(lines[1]).toContain(",app.example.com,,1,2,");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("filters an assessment report to its own findings and adds coverage", () =>
    Effect.gen(function* () {
      const reports = yield* setup;
      const assessments = yield* Assessments.AssessmentService;
      const sql = yield* SqlClient.SqlClient;
      const assessment = yield* assessments.create({
        projectId,
        title: "Portal review",
        goal: "Find auth bypasses.",
      });
      yield* assessments.addTargets({
        assessmentId: assessment.id,
        entries: [{ kind: "subdomain", value: "app.example.com" }],
      });
      yield* sql`INSERT INTO assessment_runs (id, assessment_id, thread_id, status, started_at)
        VALUES ('run-1', ${assessment.id}, 'worker-thread', 'completed', '2026-01-01')`;
      yield* sql`INSERT INTO assessment_nodes
        (id, assessment_id, kind, state, payload_json, created_at, updated_at)
        VALUES ('node-1', ${assessment.id}, 'finding', 'open', ${JSON.stringify({ findingId: "f-high" })},
          '2026-01-01', '2026-01-01')`;

      const json = JSON.parse(
        (yield* reports.generate({ projectId, assessmentId: assessment.id, format: "json" }))
          .content,
      );
      expect(json.assessment).toMatchObject({
        id: assessment.id,
        title: "Portal review",
        coverage: { counts: { targets: 1, covered: 0 } },
      });
      expect(json.summary.total).toBe(2);
      expect(json.findingsOmitted).toBe(0);
      expect(json.findings.map((finding: { id: string }) => finding.id)).toEqual([
        "f-high",
        "f-low",
      ]);
      const again = yield* reports.generate({
        projectId,
        assessmentId: assessment.id,
        format: "json",
      });
      expect(JSON.parse(again.content)).toEqual(json);
      expect(
        (yield* reports.list({ projectId, assessmentId: assessment.id })).reports,
      ).toHaveLength(2);

      expect(
        (yield* reports
          .generate({ projectId: otherProject, assessmentId: assessment.id, format: "json" })
          .pipe(Effect.flip)).reason,
      ).toBe("not-found");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("packages the report, one Markdown file per finding and bound traffic", () =>
    Effect.gen(function* () {
      const reports = yield* setup;
      const result = yield* reports.package({ projectId });
      const bytes = Buffer.from(result.contentBase64, "base64");
      expect(result.filename).toMatch(/^evidence-.*\.zip$/);
      expect(result.findingCount).toBe(3);
      expect(result.trafficCount).toBe(1);
      expect(result.truncated).toBe(false);
      expect(result.byteLength).toBe(bytes.length);
      expect(bytes.subarray(0, 4).toString("latin1")).toBe("PK\u0003\u0004");
      const raw = bytes.toString("latin1");
      expect(raw).toContain("report.md");
      expect(raw).toContain("findings.json");
      expect(raw).toContain("manifest.json");
      expect(raw).toContain("findings/critical_admin-panel-without-auth_f-critical.md");
      expect(raw).toContain("traffic/f-critical-1.http");
      expect(raw).toContain("Authorization: [redacted]");
    }).pipe(Effect.provide(layer)),
  );
});
