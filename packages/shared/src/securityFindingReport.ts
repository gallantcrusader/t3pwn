/**
 * Deterministic ranking (business impact, then severity) and SARIF/Markdown rendering
 * for agent-supplied security findings — pure, no model or IO; evidence/PoC are inert.
 * Ported from 0's finding-priority + report-formatter split (0sec-labs/0, MIT OR Apache-2.0).
 */

export type FindingSeverity = "critical" | "high" | "medium" | "low" | "info";
export type BusinessImpact = "headline" | "notable" | "modest" | "noise" | "unassessed";

export interface SecurityFinding {
  readonly id: string;
  readonly title: string;
  readonly severity: FindingSeverity;
  readonly category: string;
  readonly businessImpact?: BusinessImpact | undefined;
  /** Where it lives: a `file:line`, an address, a URL — free-form. */
  readonly location?: string | undefined;
  readonly description?: string | undefined;
  /** Inert supporting strings (request/response snippets, logs). Never executed. */
  readonly evidence?: ReadonlyArray<string> | undefined;
  /** Inert reproduction steps. Carried as data, never run or followed. */
  readonly pocSteps?: ReadonlyArray<string> | undefined;
  readonly references?: ReadonlyArray<string> | undefined;
}

const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

// Unassessed ranks below assessed tiers but above explicit noise, so an
// un-triaged finding is never buried and never inflated.
const IMPACT_RANK: Readonly<Record<BusinessImpact, number>> = {
  headline: 0,
  notable: 1,
  modest: 2,
  unassessed: 3,
  noise: 4,
};

/** A finding's sort key: lower sorts first (more important). */
function getFindingPriority(finding: SecurityFinding): number {
  const impact = IMPACT_RANK[finding.businessImpact ?? "unassessed"];
  return impact * 10 + SEVERITY_RANK[finding.severity];
}

/** Business impact first, then technical severity, then id — a reproducible order. */
export function compareFindingsByBusinessPriority(a: SecurityFinding, b: SecurityFinding): number {
  const byPriority = getFindingPriority(a) - getFindingPriority(b);
  if (byPriority !== 0) return byPriority;
  return a.id.localeCompare(b.id);
}

export function rankFindings(
  findings: ReadonlyArray<SecurityFinding>,
): ReadonlyArray<SecurityFinding> {
  return [...findings].sort(compareFindingsByBusinessPriority);
}

const SARIF_LEVEL: Readonly<Record<FindingSeverity, string>> = {
  critical: "error",
  high: "error",
  medium: "warning",
  low: "note",
  info: "note",
};

export interface ReportMeta {
  readonly toolName: string;
  readonly toolVersion: string;
}

/** SARIF 2.1.0 as a pretty-printed JSON string. Locations and PoC steps are inert data. */
export function formatSarif(findings: ReadonlyArray<SecurityFinding>, meta: ReportMeta): string {
  const ranked = rankFindings(findings);
  const rules = ranked.map((finding) => ({
    id: finding.id,
    name: finding.category,
    shortDescription: { text: finding.title },
  }));
  const results = ranked.map((finding) => ({
    ruleId: finding.id,
    level: SARIF_LEVEL[finding.severity],
    message: {
      text: [
        finding.title,
        finding.description,
        finding.businessImpact ? `Business impact: ${finding.businessImpact}.` : undefined,
        finding.pocSteps && finding.pocSteps.length > 0
          ? `PoC steps (inert): ${finding.pocSteps.join(" | ")}`
          : undefined,
      ]
        .filter((part): part is string => part !== undefined)
        .join("\n"),
    },
    properties: {
      severity: finding.severity,
      category: finding.category,
      ...(finding.businessImpact ? { businessImpact: finding.businessImpact } : {}),
    },
    ...(finding.location
      ? {
          locations: [{ physicalLocation: { artifactLocation: { uri: finding.location } } }],
        }
      : {}),
  }));
  return JSON.stringify(
    {
      $schema: "https://json.schemastore.org/sarif-2.1.0.json",
      version: "2.1.0",
      runs: [
        {
          tool: { driver: { name: meta.toolName, version: meta.toolVersion, rules } },
          results,
        },
      ],
    },
    null,
    2,
  );
}

function countBySeverity(findings: ReadonlyArray<SecurityFinding>): string {
  const counts = new Map<FindingSeverity, number>();
  for (const finding of findings)
    counts.set(finding.severity, (counts.get(finding.severity) ?? 0) + 1);
  const order: ReadonlyArray<FindingSeverity> = ["critical", "high", "medium", "low", "info"];
  return order
    .filter((severity) => counts.has(severity))
    .map((severity) => `${counts.get(severity)} ${severity}`)
    .join(", ");
}

/** A Markdown report, findings most-severe-first. Evidence/PoC rendered as fenced text. */
export function formatMarkdown(findings: ReadonlyArray<SecurityFinding>, meta: ReportMeta): string {
  const ranked = rankFindings(findings);
  const lines: string[] = [
    `# ${meta.toolName} security findings`,
    "",
    ranked.length === 0 ? "No findings." : `${ranked.length} findings: ${countBySeverity(ranked)}.`,
    "",
  ];
  for (const finding of ranked) {
    lines.push(`## [${finding.severity}] ${finding.title}`);
    lines.push("");
    lines.push(`- Category: ${finding.category}`);
    if (finding.businessImpact) lines.push(`- Business impact: ${finding.businessImpact}`);
    if (finding.location) lines.push(`- Location: \`${finding.location}\``);
    if (finding.description) {
      lines.push("");
      lines.push(finding.description);
    }
    if (finding.pocSteps && finding.pocSteps.length > 0) {
      lines.push("");
      lines.push("Reproduction (inert, do not execute automatically):");
      lines.push("```");
      lines.push(...finding.pocSteps);
      lines.push("```");
    }
    if (finding.references && finding.references.length > 0) {
      lines.push("");
      lines.push(`References: ${finding.references.join(", ")}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
