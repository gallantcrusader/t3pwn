import { describe, expect, it } from "vite-plus/test";

import { renderSecurityDashboardHtml, type DashboardFinding } from "./securityDashboard.ts";

const finding = (
  over: Partial<DashboardFinding> & Pick<DashboardFinding, "severity" | "title">,
): DashboardFinding => over;

describe("renderSecurityDashboardHtml", () => {
  it("is a self-contained document with severity counts, most severe first", () => {
    const { html, height } = renderSecurityDashboardHtml({
      title: "Scan results",
      findings: [
        finding({ severity: "low", title: "Low one" }),
        finding({ severity: "critical", title: "Critical one", location: "a.ts:1" }),
      ],
    });
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain("1 critical");
    expect(html).toContain("1 low");
    // Critical card appears before the low card.
    expect(html.indexOf("Critical one")).toBeLessThan(html.indexOf("Low one"));
    expect(height).toBeGreaterThan(80);
  });

  it("escapes HTML in finding content", () => {
    const { html } = renderSecurityDashboardHtml({
      title: "T",
      findings: [finding({ severity: "high", title: "<img src=x onerror=alert(1)>" })],
    });
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
  });

  it("shows an empty state for no findings", () => {
    const { html } = renderSecurityDashboardHtml({ title: "Clean", findings: [] });
    expect(html).toContain("No findings.");
  });
});
