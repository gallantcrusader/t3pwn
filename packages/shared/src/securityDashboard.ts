/**
 * Pure renderer for a self-contained security-findings dashboard, shown inline
 * in a thread through t3code's html_render pipeline. Deterministic HTML with no
 * scripts; theme-aware and clamped to the render frame's height bounds.
 */

import { HTML_RENDER_MAX_HEIGHT, HTML_RENDER_MIN_HEIGHT } from "./htmlRender.ts";

export type DashboardSeverity = "critical" | "high" | "medium" | "low" | "info";

export interface DashboardFinding {
  readonly severity: DashboardSeverity;
  readonly title: string;
  readonly category?: string | undefined;
  readonly location?: string | undefined;
  readonly detail?: string | undefined;
}

const SEVERITY_ORDER: ReadonlyArray<DashboardSeverity> = [
  "critical",
  "high",
  "medium",
  "low",
  "info",
];

const SEVERITY_COLOR: Readonly<Record<DashboardSeverity, string>> = {
  critical: "#e5484d",
  high: "#f76b15",
  medium: "#f5a623",
  low: "#4c6ef5",
  info: "#868e96",
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function severityRank(severity: DashboardSeverity): number {
  return SEVERITY_ORDER.indexOf(severity);
}

/** Build a self-contained HTML dashboard and a frame height for html_render. */
export function renderSecurityDashboardHtml(input: {
  readonly title: string;
  readonly findings: ReadonlyArray<DashboardFinding>;
}): { readonly html: string; readonly height: number } {
  const findings = [...input.findings].sort(
    (a, b) => severityRank(a.severity) - severityRank(b.severity),
  );
  const counts = new Map<DashboardSeverity, number>();
  for (const finding of findings)
    counts.set(finding.severity, (counts.get(finding.severity) ?? 0) + 1);

  const pills = SEVERITY_ORDER.filter((severity) => counts.has(severity))
    .map(
      (severity) =>
        `<span class="pill" style="--c:${SEVERITY_COLOR[severity]}">${counts.get(severity)} ${severity}</span>`,
    )
    .join("");

  const summary =
    findings.length === 0
      ? `<p class="empty">No findings.</p>`
      : `<div class="pills">${pills}</div>`;

  const cards = findings
    .map((finding) => {
      const meta = [finding.category, finding.location]
        .filter((part): part is string => typeof part === "string" && part.length > 0)
        .map((part) => `<span class="meta">${escapeHtml(part)}</span>`)
        .join("");
      const detail = finding.detail ? `<p class="detail">${escapeHtml(finding.detail)}</p>` : "";
      return `<article class="card" style="--c:${SEVERITY_COLOR[finding.severity]}">
  <div class="row"><span class="badge">${finding.severity}</span><h2>${escapeHtml(finding.title)}</h2></div>
  ${meta ? `<div class="metas">${meta}</div>` : ""}
  ${detail}
</article>`;
    })
    .join("\n");

  const height = Math.min(
    HTML_RENDER_MAX_HEIGHT,
    Math.max(HTML_RENDER_MIN_HEIGHT, 120 + findings.length * 92 + (findings.length === 0 ? 40 : 0)),
  );

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(input.title)}</title>
<style>
  :root { color-scheme: light dark; --fg: #1a1a1a; --muted: #6b7280; --card: rgba(0,0,0,0.03); --border: rgba(0,0,0,0.12); }
  @media (prefers-color-scheme: dark) { :root { --fg: #ededed; --muted: #9aa0a6; --card: rgba(255,255,255,0.04); --border: rgba(255,255,255,0.14); } }
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, sans-serif; color: var(--fg); background: transparent; }
  header { margin-bottom: 14px; }
  h1 { font-size: 16px; margin: 0 0 8px; }
  .pills { display: flex; flex-wrap: wrap; gap: 6px; }
  .pill { font-size: 12px; font-weight: 600; padding: 2px 8px; border-radius: 999px; color: var(--c); border: 1px solid var(--c); }
  .empty { color: var(--muted); }
  .card { border: 1px solid var(--border); border-left: 3px solid var(--c); border-radius: 8px; background: var(--card); padding: 10px 12px; margin: 8px 0; }
  .row { display: flex; align-items: baseline; gap: 8px; }
  .badge { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .03em; color: var(--c); flex: none; }
  h2 { font-size: 14px; font-weight: 600; margin: 0; }
  .metas { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 4px; }
  .meta { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--muted); }
  .detail { margin: 6px 0 0; color: var(--muted); font-size: 13px; }
</style>
</head>
<body>
<header>
  <h1>${escapeHtml(input.title)}</h1>
  ${summary}
</header>
${cards}
</body>
</html>`;

  return { html, height };
}
