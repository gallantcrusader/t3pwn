import { describe, expect, it } from "vite-plus/test";

import {
  compareFindingsByBusinessPriority,
  formatMarkdown,
  formatSarif,
  rankFindings,
  type SecurityFinding,
} from "./securityFindingReport.ts";

const finding = (
  over: Partial<SecurityFinding> & Pick<SecurityFinding, "id">,
): SecurityFinding => ({
  title: `Finding ${over.id}`,
  severity: "medium",
  category: "misc",
  ...over,
});

describe("ranking", () => {
  it("orders by business impact, then severity, then id", () => {
    const ranked = rankFindings([
      finding({ id: "c", severity: "critical", businessImpact: "noise" }),
      finding({ id: "b", severity: "low", businessImpact: "headline" }),
      finding({ id: "a", severity: "high", businessImpact: "headline" }),
    ]);
    expect(ranked.map((f) => f.id)).toEqual(["a", "b", "c"]);
  });

  it("places an unassessed finding below assessed tiers but above noise", () => {
    const high = finding({ id: "h", severity: "high", businessImpact: "modest" });
    const un = finding({ id: "u", severity: "critical" });
    const noise = finding({ id: "n", severity: "critical", businessImpact: "noise" });
    expect([noise, un, high].sort(compareFindingsByBusinessPriority).map((f) => f.id)).toEqual([
      "h",
      "u",
      "n",
    ]);
  });
});

describe("formatSarif", () => {
  it("emits valid SARIF with mapped levels and inert PoC text", () => {
    const sarif = JSON.parse(
      formatSarif(
        [
          finding({
            id: "f1",
            severity: "critical",
            category: "rce",
            pocSteps: ["curl http://x/ -d @payload"],
          }),
          finding({ id: "f2", severity: "low" }),
        ],
        { toolName: "t3-security", toolVersion: "1.0.0" },
      ),
    );
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0].results[0]).toMatchObject({ ruleId: "f1", level: "error" });
    expect(sarif.runs[0].results[0].message.text).toContain("PoC steps (inert)");
    expect(sarif.runs[0].results[1].level).toBe("note");
  });
});

describe("formatMarkdown", () => {
  it("summarizes counts and renders each finding", () => {
    const md = formatMarkdown(
      [finding({ id: "f1", severity: "high", title: "SQLi", location: "app.ts:10" })],
      { toolName: "t3-security", toolVersion: "1.0.0" },
    );
    expect(md).toContain("1 findings: 1 high.");
    expect(md).toContain("## [high] SQLi");
    expect(md).toContain("`app.ts:10`");
  });

  it("says so when there are no findings", () => {
    expect(formatMarkdown([], { toolName: "t3-security", toolVersion: "1.0.0" })).toContain(
      "No findings.",
    );
  });
});
