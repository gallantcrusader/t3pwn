import {
  AssessmentEvidencePackageInput,
  AssessmentEvidencePackageResult,
  AssessmentReportId,
  AssessmentReportSummary,
  FindingDeliveryError,
  type AssessmentReportFormat,
  type AssessmentReportGetInput,
  type AssessmentReportInput,
  type AssessmentReportListInput,
  type AssessmentReportListResult,
  type AssessmentReportResult,
} from "@t3tools/contracts/findingDelivery";
import {
  FindingEvidence,
  FindingId,
  type FindingSeverity,
  type FindingTrafficBinding,
} from "@t3tools/contracts/finding";
import { type AssessmentCoverage, type AssessmentId } from "@t3tools/contracts/assessment";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as Assessments from "../assessments/AssessmentService.ts";
import * as TrafficEvidence from "../traffic/TrafficEvidenceService.ts";
import { writeZipStore } from "../zipWriter.ts";

export class FindingReportService extends Context.Service<
  FindingReportService,
  {
    /** Renders the project's (or one assessment's) findings and stores the report for download. */
    readonly generate: (
      input: AssessmentReportInput,
    ) => Effect.Effect<AssessmentReportResult, FindingDeliveryError>;
    /** Newest first, without content. */
    readonly list: (
      input: AssessmentReportListInput,
    ) => Effect.Effect<AssessmentReportListResult, FindingDeliveryError>;
    readonly get: (
      input: AssessmentReportGetInput,
    ) => Effect.Effect<AssessmentReportResult, FindingDeliveryError>;
    /** A ZIP with the summary report, per-finding Markdown and bound HTTP exchanges. */
    readonly package: (
      input: AssessmentEvidencePackageInput,
    ) => Effect.Effect<AssessmentEvidencePackageResult, FindingDeliveryError>;
  }
>()("t3/findings/FindingReportService") {}

/** Findings past this many are counted but left out of the report body. */
const REPORT_FINDING_LIMIT = 500;
/** Stays under the `assessment_reports.content` check with room for the closing notes. */
const REPORT_CHAR_BUDGET = 2_000_000;
const DESCRIPTION_LIMIT = 6_000;
const FIX_LIMIT = 3_000;
const EVIDENCE_TEXT_LIMIT = 2_000;
const EVIDENCE_ITEM_LIMIT = 8;
const TRAFFIC_HEAD_LIMIT = 1_500;
const TRAFFIC_BODY_LIMIT = 800;
const TRAFFIC_ITEM_LIMIT = 4;
const CSV_CELL_LIMIT = 4_000;
const TABLE_ROW_LIMIT = 100;

const SEVERITIES: ReadonlyArray<FindingSeverity> = ["critical", "high", "medium", "low", "info"];
const SEVERITY_LABEL: Record<FindingSeverity, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  info: "Informational",
};
const EXTENSION: Record<AssessmentReportFormat, string> = {
  markdown: "md",
  json: "json",
  csv: "csv",
};
const METHODOLOGY =
  "Findings were reported by agents working inside the engagement scope and recorded with their " +
  "evidence. Severity is the reporter's rating and status reflects triage at generation time. " +
  "Duplicate reports merged into a finding are counted, not repeated. Captured traffic is shown " +
  "as frozen snapshots with credential headers masked. Long fields are truncated where noted; " +
  "the full record stays in T3 Code.";

const clip = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit)}… [truncated ${text.length - limit} chars]`;

const SECRET_HEADER =
  /^((?:proxy-)?authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrf-token|api-key)(\s*:\s*)(.*)$/gim;
/** Masks credential header values in a captured request or response head. */
const redactHead = (head: string): string => head.replace(SECRET_HEADER, "$1$2[redacted]");

/** RFC 4180 quoting, plus a leading quote on cells a spreadsheet would run as a formula. */
const csvCell = (value: string | number | null): string => {
  if (value === null) return "";
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

const tableCell = (text: string): string =>
  text.replace(/\r?\n/g, " ").replaceAll("|", "\\|").trim() || "-";
const inline = (text: string): string => text.replace(/\s*\r?\n\s*/g, " ").trim();
const fence = (body: string, language = "text"): string => {
  const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map((run) => run.length));
  const ticks = "`".repeat(Math.max(3, longest + 1));
  return `${ticks}${language}\n${body}\n${ticks}`;
};
const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "") || "findings";

interface FindingRow {
  readonly id: string;
  readonly severity: FindingSeverity;
  readonly title: string;
  readonly status: string;
  readonly createdAt: string;
  readonly threadId: string | null;
  readonly description: string;
  readonly evidenceJson: string;
  readonly suggestedFix: string;
  readonly duplicateCount: number;
}

interface AssetRow {
  readonly findingId: string;
  readonly id: string;
  readonly type: string;
  readonly label: string;
  readonly port: number | null;
}

interface ReportEvidence {
  readonly kind: FindingEvidence["kind"];
  readonly title: string;
  readonly body: string;
  readonly note: string | null;
}

interface ReportTraffic {
  readonly role: string;
  readonly method: string;
  readonly url: string;
  readonly status: number;
  readonly note: string;
  readonly requestHead: string;
  readonly responseHead: string;
  readonly requestBody: string;
  readonly responseBody: string;
}

interface ReportFinding {
  readonly id: string;
  readonly severity: FindingSeverity;
  readonly status: string;
  readonly title: string;
  readonly createdAt: string;
  readonly threadId: string | null;
  readonly duplicateCount: number;
  readonly assets: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  readonly description: string;
  readonly suggestedFix: string;
  readonly evidence: ReadonlyArray<ReportEvidence>;
  readonly evidenceOmitted: number;
  readonly traffic: ReadonlyArray<ReportTraffic>;
  readonly trafficOmitted: number;
}

export interface ReportModel {
  readonly generatedAt: string;
  readonly project: { readonly id: string; readonly title: string };
  readonly assessment: {
    readonly id: string;
    readonly title: string;
    readonly status: string;
    readonly goal: string;
    readonly coverage: AssessmentCoverage;
  } | null;
  readonly total: number;
  readonly bySeverity: Record<FindingSeverity, number>;
  readonly byStatus: Record<string, number>;
  readonly assets: ReadonlyArray<{
    readonly id: string;
    readonly type: string;
    readonly label: string;
    readonly findings: number;
  }>;
  readonly findings: ReadonlyArray<ReportFinding>;
}

const decodeEvidence = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(FindingEvidence)),
);

const toEvidence = (evidence: FindingEvidence): ReportEvidence => {
  const note = "note" in evidence && evidence.note !== undefined ? clip(evidence.note, 500) : null;
  switch (evidence.kind) {
    case "source":
      return {
        kind: "source",
        title: `${evidence.path}:${evidence.startLine}-${evidence.endLine}`,
        body: clip(evidence.snippet, EVIDENCE_TEXT_LIMIT),
        note,
      };
    case "command":
      return {
        kind: "command",
        title: clip(inline(evidence.command), 300),
        body: clip(evidence.output, EVIDENCE_TEXT_LIMIT),
        note,
      };
    case "http":
      return { kind: "http", title: `Traffic snapshot ${evidence.snapshotId}`, body: "", note };
    case "text":
      return { kind: "text", title: "Text", body: clip(evidence.text, EVIDENCE_TEXT_LIMIT), note };
  }
};

const toTraffic = (binding: FindingTrafficBinding): ReportTraffic => ({
  role: binding.role,
  method: binding.snapshot.method,
  url: clip(binding.snapshot.url, 500),
  status: binding.snapshot.status,
  note: clip(binding.note, 500),
  requestHead: clip(redactHead(binding.snapshot.reqHead), TRAFFIC_HEAD_LIMIT),
  responseHead: clip(redactHead(binding.snapshot.respHead), TRAFFIC_HEAD_LIMIT),
  requestBody: clip(binding.snapshot.reqBodyPreview, TRAFFIC_BODY_LIMIT),
  responseBody: clip(binding.snapshot.respBodyPreview, TRAFFIC_BODY_LIMIT),
});

const renderFindingMarkdown = (finding: ReportFinding, index: number): string => {
  const lines = [
    `#### ${index}. ${inline(finding.title)}`,
    "",
    `- **ID:** \`${finding.id}\``,
    `- **Severity:** ${SEVERITY_LABEL[finding.severity]} · **Status:** ${finding.status}`,
    `- **Reported:** ${finding.createdAt}`,
  ];
  if (finding.duplicateCount > 0)
    lines.push(`- **Duplicate reports merged:** ${finding.duplicateCount}`);
  if (finding.assets.length > 0)
    lines.push(`- **Assets:** ${finding.assets.map((asset) => inline(asset.label)).join(", ")}`);
  lines.push("", finding.description);
  if (finding.evidence.length > 0) {
    lines.push("", "**Evidence**");
    finding.evidence.forEach((evidence, position) => {
      lines.push("", `${position + 1}. ${evidence.kind}: ${inline(evidence.title)}`);
      if (evidence.body !== "") lines.push("", fence(evidence.body));
      if (evidence.note !== null) lines.push("", `   _Note:_ ${inline(evidence.note)}`);
    });
    if (finding.evidenceOmitted > 0)
      lines.push("", `_${finding.evidenceOmitted} more evidence items omitted._`);
  }
  if (finding.traffic.length > 0) {
    lines.push("", "**Captured traffic**");
    for (const exchange of finding.traffic) {
      lines.push(
        "",
        `- ${exchange.role}: \`${exchange.method} ${inline(exchange.url)}\` → ${exchange.status}` +
          (exchange.note === "" ? "" : `: ${inline(exchange.note)}`),
        "",
        fence(
          [exchange.requestHead, exchange.requestBody, exchange.responseHead, exchange.responseBody]
            .map((part) => part.trim())
            .filter((part) => part !== "")
            .join("\n\n"),
          "http",
        ),
      );
    }
    if (finding.trafficOmitted > 0)
      lines.push("", `_${finding.trafficOmitted} more captured exchanges omitted._`);
  }
  if (finding.suggestedFix.trim() !== "")
    lines.push("", "**Suggested fix**", "", finding.suggestedFix);
  return lines.join("\n");
};

const renderMarkdown = (model: ReportModel): string => {
  const title = model.assessment?.title ?? model.project.title;
  const head = [
    `# Security findings report: ${inline(title)}`,
    "",
    `Generated ${model.generatedAt} · Project: ${inline(model.project.title)}` +
      (model.assessment === null
        ? ""
        : ` · Assessment: ${inline(model.assessment.title)} (${model.assessment.status})`),
    "",
    "## Summary",
    "",
    `${model.total} finding${model.total === 1 ? "" : "s"}` +
      (model.total > model.findings.length ? `, ${model.findings.length} detailed below.` : "."),
    "",
    "| Severity | Findings |",
    "| --- | ---: |",
    ...SEVERITIES.map(
      (severity) => `| ${SEVERITY_LABEL[severity]} | ${model.bySeverity[severity]} |`,
    ),
    "",
    "| Status | Findings |",
    "| --- | ---: |",
    ...Object.entries(model.byStatus)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([status, count]) => `| ${status} | ${count} |`),
  ];
  if (model.assessment !== null) {
    const { coverage } = model.assessment;
    head.push(
      "",
      "## Coverage",
      "",
      ...(model.assessment.goal.trim() === ""
        ? []
        : [`Goal: ${inline(model.assessment.goal)}`, ""]),
      `${coverage.counts.covered} of ${coverage.counts.targets} targets covered · ` +
        `${coverage.counts.assets} assets · ${coverage.counts.facts} facts · ` +
        `${coverage.counts.findings} findings on assessment assets`,
    );
    if (coverage.entries.length > 0) {
      head.push("", "| Target | Kind | Covered | Findings |", "| --- | --- | --- | ---: |");
      for (const entry of coverage.entries.slice(0, TABLE_ROW_LIMIT))
        head.push(
          `| ${tableCell(entry.value)} | ${entry.kind} | ${entry.covered ? "yes" : "no"} | ${entry.findingCount} |`,
        );
      if (coverage.entries.length > TABLE_ROW_LIMIT)
        head.push("", `_${coverage.entries.length - TABLE_ROW_LIMIT} more targets omitted._`);
    }
  }
  head.push("", "## Assets", "");
  if (model.assets.length === 0) head.push("No assets are linked to these findings.");
  else {
    head.push("| Asset | Type | Findings |", "| --- | --- | ---: |");
    for (const asset of model.assets.slice(0, TABLE_ROW_LIMIT))
      head.push(`| ${tableCell(asset.label)} | ${asset.type} | ${asset.findings} |`);
    if (model.assets.length > TABLE_ROW_LIMIT)
      head.push("", `_${model.assets.length - TABLE_ROW_LIMIT} more assets omitted._`);
  }
  head.push("", "## Findings");
  const tail = ["", "## Methodology", "", METHODOLOGY, ""].join("\n");

  let body = head.join("\n");
  let written = 0;
  let index = 0;
  for (const severity of SEVERITIES) {
    const group = model.findings.filter((finding) => finding.severity === severity);
    if (group.length === 0) continue;
    const heading = `\n\n### ${SEVERITY_LABEL[severity]} (${model.bySeverity[severity]})`;
    let headed = false;
    for (const finding of group) {
      const section = `\n\n${renderFindingMarkdown(finding, index + 1)}`;
      const add = (headed ? "" : heading) + section;
      if (body.length + add.length + tail.length > REPORT_CHAR_BUDGET) break;
      body += add;
      headed = true;
      index++;
      written++;
    }
  }
  if (model.total === 0) body += "\n\nNo findings.";
  else if (written < model.total)
    body += `\n\n_${model.total - written} findings omitted to keep the report bounded. Export JSON or open T3 Code for the rest._`;
  return `${body}\n${tail}`;
};

const CSV_COLUMNS = [
  "id",
  "severity",
  "status",
  "title",
  "created_at",
  "assets",
  "thread_id",
  "duplicate_count",
  "evidence_count",
  "description",
  "suggested_fix",
] as const;

const renderCsv = (model: ReportModel): string => {
  const rows = [CSV_COLUMNS.join(",")];
  let size = rows[0]!.length;
  for (const finding of model.findings) {
    const row = [
      finding.id,
      finding.severity,
      finding.status,
      finding.title,
      finding.createdAt,
      finding.assets.map((asset) => asset.label).join("; "),
      finding.threadId,
      finding.duplicateCount,
      finding.evidence.length + finding.evidenceOmitted,
      clip(finding.description, CSV_CELL_LIMIT),
      clip(finding.suggestedFix, CSV_CELL_LIMIT),
    ]
      .map(csvCell)
      .join(",");
    if (size + row.length + 2 > REPORT_CHAR_BUDGET) break;
    rows.push(row);
    size += row.length + 2;
  }
  return `${rows.join("\r\n")}\r\n`;
};

const renderJson = (model: ReportModel): string => {
  const base = {
    schemaVersion: 1,
    generatedAt: model.generatedAt,
    project: model.project,
    assessment:
      model.assessment === null
        ? null
        : {
            id: model.assessment.id,
            title: model.assessment.title,
            status: model.assessment.status,
            goal: model.assessment.goal,
            coverage: {
              counts: model.assessment.coverage.counts,
              targets: model.assessment.coverage.entries.slice(0, TABLE_ROW_LIMIT).map((entry) => ({
                kind: entry.kind,
                value: entry.value,
                covered: entry.covered,
                findingCount: entry.findingCount,
              })),
            },
          },
    summary: {
      total: model.total,
      bySeverity: model.bySeverity,
      byStatus: Object.fromEntries(
        Object.entries(model.byStatus).toSorted(([a], [b]) => a.localeCompare(b)),
      ),
    },
    assets: model.assets,
    methodology: METHODOLOGY,
  };
  let size = JSON.stringify(base, null, 2).length;
  const findings: ReportFinding[] = [];
  for (const finding of model.findings) {
    const length = JSON.stringify(finding, null, 2).length + 8;
    if (size + length > REPORT_CHAR_BUDGET) break;
    findings.push(finding);
    size += length;
  }
  return `${JSON.stringify(
    { ...base, findingsOmitted: model.total - findings.length, findings },
    null,
    2,
  )}\n`;
};

const renderManifest = (model: ReportModel, trafficCount: number, truncated: boolean) =>
  `${JSON.stringify(
    {
      schemaVersion: 1,
      generatedAt: model.generatedAt,
      project: model.project,
      assessment: model.assessment?.id ?? null,
      findingCount: model.findings.length,
      trafficCount,
      truncated,
    },
    null,
    2,
  )}\n`;

const isDeliveryError = Schema.is(FindingDeliveryError);
const storageError = (cause: unknown) =>
  isDeliveryError(cause) ? cause : new FindingDeliveryError({ reason: "storage", cause });

const decodeSummary = Schema.decodeUnknownEffect(AssessmentReportSummary);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const assessments = yield* Assessments.AssessmentService;
  const trafficEvidence = yield* TrafficEvidence.TrafficEvidenceService;

  // A finding belongs to an assessment through the threads that worked it or its graph node.
  const assessmentFilter = (id: AssessmentId | undefined) =>
    id === undefined
      ? sql`1 = 1`
      : sql`(f.thread_id IN (
            SELECT thread_id FROM assessment_runs WHERE assessment_id = ${id}
            UNION SELECT thread_id FROM assessment_workers WHERE assessment_id = ${id}
            UNION SELECT planner_thread_id FROM assessments WHERE id = ${id}
            UNION SELECT control_thread_id FROM assessments WHERE id = ${id})
          OR f.id IN (SELECT json_extract(payload_json, '$.findingId') FROM assessment_nodes
            WHERE assessment_id = ${id} AND kind = 'finding'))`;

  const collect = Effect.fn("FindingReportService.collect")(function* (
    input: AssessmentReportInput,
  ) {
    const projects = yield* sql<{ readonly title: string }>`SELECT title FROM projection_projects
      WHERE project_id = ${input.projectId} AND deleted_at IS NULL`;
    const project = projects[0];
    if (project === undefined) return yield* new FindingDeliveryError({ reason: "not-found" });
    let assessment: ReportModel["assessment"] = null;
    if (input.assessmentId !== undefined) {
      const found = yield* assessments
        .get(input.assessmentId)
        .pipe(Effect.mapError((cause) => new FindingDeliveryError({ reason: "not-found", cause })));
      if (found.projectId !== input.projectId)
        return yield* new FindingDeliveryError({ reason: "not-found" });
      const coverage = yield* assessments.coverage(found.id).pipe(Effect.mapError(storageError));
      assessment = {
        id: found.id,
        title: found.title,
        status: found.status,
        goal: found.goal,
        coverage,
      };
    }
    const filter = assessmentFilter(input.assessmentId);
    const counts = yield* sql<{
      readonly severity: FindingSeverity;
      readonly status: string;
      readonly n: number;
    }>`
      SELECT f.severity, f.status, COUNT(*) AS n FROM project_findings AS f
      WHERE f.project_id = ${input.projectId} AND f.merged_into IS NULL AND ${filter}
      GROUP BY f.severity, f.status`;
    const rows = yield* sql<FindingRow>`
      SELECT f.id, f.severity, f.title, f.status, f.created_at AS "createdAt",
        f.thread_id AS "threadId", f.description, f.evidence_json AS "evidenceJson",
        f.suggested_fix AS "suggestedFix",
        (SELECT COUNT(*) FROM project_findings AS m WHERE m.merged_into = f.id) AS "duplicateCount"
      FROM project_findings AS f
      WHERE f.project_id = ${input.projectId} AND f.merged_into IS NULL AND ${filter}
      ORDER BY CASE f.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2
          WHEN 'low' THEN 3 ELSE 4 END, f.created_at, f.id
      LIMIT ${REPORT_FINDING_LIMIT}`;
    const ids = rows.map((row) => row.id);
    const assetRows =
      ids.length === 0
        ? []
        : yield* sql<AssetRow>`
          SELECT fa.finding_id AS "findingId", a.id, a.type, a.port,
            COALESCE(a.url, a.domain, a.ip, a.app_name, a.bundle_id, a.service_name, a.id) AS label
          FROM finding_assets AS fa JOIN target_assets AS a ON a.id = fa.asset_id
          WHERE fa.finding_id IN ${sql.in(ids)}
          ORDER BY label, a.id`;
    const assetsByFinding = new Map<string, Array<{ id: string; label: string }>>();
    const assetTotals = new Map<
      string,
      { id: string; type: string; label: string; findings: number }
    >();
    for (const row of assetRows) {
      const label =
        row.port === null || row.label.includes(`:${row.port}`)
          ? row.label
          : `${row.label}:${row.port}`;
      const list = assetsByFinding.get(row.findingId) ?? [];
      list.push({ id: row.id, label });
      assetsByFinding.set(row.findingId, list);
      const total = assetTotals.get(row.id) ?? { id: row.id, type: row.type, label, findings: 0 };
      total.findings++;
      assetTotals.set(row.id, total);
    }
    const collected = yield* Effect.forEach(
      rows,
      Effect.fnUntraced(function* (row) {
        const evidence = yield* decodeEvidence(row.evidenceJson).pipe(
          Effect.orElseSucceed((): ReadonlyArray<FindingEvidence> => []),
        );
        const bindings = yield* trafficEvidence
          .listForFinding({ projectId: input.projectId, id: FindingId.make(row.id) })
          .pipe(Effect.orElseSucceed((): ReadonlyArray<FindingTrafficBinding> => []));
        return {
          finding: {
            id: row.id,
            severity: row.severity,
            status: row.status,
            title: row.title,
            createdAt: row.createdAt,
            threadId: row.threadId,
            duplicateCount: row.duplicateCount,
            assets: assetsByFinding.get(row.id) ?? [],
            description: clip(row.description, DESCRIPTION_LIMIT),
            suggestedFix: clip(row.suggestedFix, FIX_LIMIT),
            evidence: evidence.slice(0, EVIDENCE_ITEM_LIMIT).map(toEvidence),
            evidenceOmitted: Math.max(0, evidence.length - EVIDENCE_ITEM_LIMIT),
            traffic: bindings.slice(0, TRAFFIC_ITEM_LIMIT).map(toTraffic),
            trafficOmitted: Math.max(0, bindings.length - TRAFFIC_ITEM_LIMIT),
          } satisfies ReportFinding,
          bindings,
        };
      }),
      { concurrency: 4 },
    );
    const findings = collected.map((entry) => entry.finding);
    const trafficBindings = new Map(collected.map((entry) => [entry.finding.id, entry.bindings]));
    const bySeverity = Object.fromEntries(SEVERITIES.map((severity) => [severity, 0])) as Record<
      FindingSeverity,
      number
    >;
    const byStatus: Record<string, number> = {};
    for (const row of counts) {
      bySeverity[row.severity] += row.n;
      byStatus[row.status] = (byStatus[row.status] ?? 0) + row.n;
    }
    return {
      model: {
        generatedAt: DateTime.formatIso(yield* DateTime.now),
        project: { id: input.projectId, title: project.title },
        assessment,
        total: counts.reduce((sum, row) => sum + row.n, 0),
        bySeverity,
        byStatus,
        assets: [...assetTotals.values()].toSorted(
          (a, b) =>
            b.findings - a.findings || a.label.localeCompare(b.label) || a.id.localeCompare(b.id),
        ),
        findings,
      } satisfies ReportModel,
      trafficBindings,
    };
  }, NodeSqliteClient.readOnly);

  const generate = Effect.fn("FindingReportService.generate")(function* (
    input: AssessmentReportInput,
  ) {
    const { model } = yield* collect(input);
    const content =
      input.format === "markdown"
        ? renderMarkdown(model)
        : input.format === "json"
          ? renderJson(model)
          : renderCsv(model);
    const stamp = model.generatedAt.replace(/[-:]/g, "").replace(/\.\d+/, "");
    const filename = `findings-${slug(model.assessment?.title ?? model.project.title)}-${stamp}.${EXTENSION[input.format]}`;
    const reportId = AssessmentReportId.make(yield* random.uuidV4());
    yield* sql`INSERT INTO assessment_reports
        (id, project_id, assessment_id, format, filename, content, created_at)
        VALUES (${reportId}, ${input.projectId}, ${input.assessmentId ?? null}, ${input.format},
          ${filename}, ${content}, ${model.generatedAt})`;
    return { reportId, filename, format: input.format, content };
  }, Effect.mapError(storageError));

  const PACKAGE_BYTE_LIMIT = 3_000_000;
  const trafficFile = (binding: FindingTrafficBinding): string =>
    [
      `${binding.role}: ${binding.snapshot.method} ${binding.snapshot.url} -> ${binding.snapshot.status}`,
      binding.note === "" ? "" : `Note: ${binding.note}`,
      "",
      "--- request ---",
      redactHead(binding.snapshot.reqHead),
      binding.snapshot.reqBodyPreview,
      "",
      "--- response ---",
      redactHead(binding.snapshot.respHead),
      binding.snapshot.respBodyPreview,
      "",
    ].join("\n");

  const pack = Effect.fn("FindingReportService.package")(function* (
    input: AssessmentEvidencePackageInput,
  ) {
    const { model, trafficBindings } = yield* collect({
      projectId: input.projectId,
      ...(input.assessmentId === undefined ? {} : { assessmentId: input.assessmentId }),
      format: "json",
    });
    const title = model.assessment?.title ?? model.project.title;
    const stamp = model.generatedAt.replace(/[-:]/g, "").replace(/\.\d+/, "");
    const filename = `evidence-${slug(title)}-${stamp}.zip`;
    const entries: Array<{ name: string; data: string }> = [
      { name: "report.md", data: renderMarkdown(model) },
      { name: "findings.json", data: renderJson(model) },
    ];
    let byteLength = 0;
    let trafficCount = 0;
    let truncated = model.total > model.findings.length;
    for (const finding of model.findings) {
      const bindings = trafficBindings.get(finding.id) ?? [];
      const markdown = `# ${SEVERITY_LABEL[finding.severity]}: ${inline(finding.title)}\n\n${renderFindingMarkdown(finding, 1)}\n`;
      const entry = {
        name: `findings/${finding.severity}_${slug(finding.title)}_${slug(finding.id)}.md`,
        data: markdown,
      };
      if (byteLength + entry.data.length > PACKAGE_BYTE_LIMIT) {
        truncated = true;
        break;
      }
      entries.push(entry);
      byteLength += entry.data.length;
      for (const [index, binding] of bindings.entries()) {
        const exchange = {
          name: `traffic/${slug(finding.id)}-${index + 1}.http`,
          data: trafficFile(binding),
        };
        if (byteLength + exchange.data.length > PACKAGE_BYTE_LIMIT) {
          truncated = true;
          break;
        }
        entries.push(exchange);
        byteLength += exchange.data.length;
        trafficCount++;
      }
      if (byteLength >= PACKAGE_BYTE_LIMIT) break;
    }
    entries.push({
      name: "manifest.json",
      data: renderManifest(model, trafficCount, truncated),
    });
    const zip = writeZipStore(entries);
    return {
      filename,
      contentBase64: Buffer.from(zip).toString("base64"),
      byteLength: zip.length,
      findingCount: model.findings.length,
      trafficCount,
      truncated,
    };
  }, Effect.mapError(storageError));

  const list = Effect.fn("FindingReportService.list")(
    function* (input: AssessmentReportListInput) {
      const assessmentId = input.assessmentId ?? null;
      const rows = yield* sql`
        SELECT id AS "reportId", project_id AS "projectId", assessment_id AS "assessmentId", format,
          filename, length(CAST(content AS BLOB)) AS "byteLength", created_at AS "createdAt"
        FROM assessment_reports
        WHERE project_id = ${input.projectId}
          AND (${assessmentId} IS NULL OR assessment_id = ${assessmentId})
        ORDER BY created_at DESC, rowid DESC LIMIT ${input.limit ?? 50}`;
      return { reports: yield* Effect.forEach(rows, (row) => decodeSummary(row)) };
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(storageError),
  );

  const get = Effect.fn("FindingReportService.get")(
    function* (input: AssessmentReportGetInput) {
      const rows = yield* sql<{
        readonly filename: string;
        readonly format: AssessmentReportFormat;
        readonly content: string;
      }>`SELECT filename, format, content FROM assessment_reports
        WHERE id = ${input.reportId} AND project_id = ${input.projectId}`;
      const row = rows[0];
      if (row === undefined) return yield* new FindingDeliveryError({ reason: "not-found" });
      return { reportId: input.reportId, ...row };
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(storageError),
  );

  return FindingReportService.of({ generate, list, get, package: pack });
});

export const layer = Layer.effect(FindingReportService, make);
