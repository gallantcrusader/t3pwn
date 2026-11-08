import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { formatMarkdown, formatSarif, rankFindings } from "@t3tools/shared/securityFindingReport";
import { evaluateInjectionProbes } from "@t3tools/shared/promptInjectionProbe";
import { renderSecurityDashboardHtml } from "@t3tools/shared/securityDashboard";
import * as Effect from "effect/Effect";

import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as SupplyChainScanService from "../../../security/SupplyChainScanService.ts";
import * as BinaryTriageService from "../../../security/BinaryTriageService.ts";
import * as CodeSecurityScanService from "../../../security/CodeSecurityScanService.ts";
import * as DependencyConfusionService from "../../../security/DependencyConfusionService.ts";
import * as ExternalMcpAdvisoryService from "../../../security/ExternalMcpAdvisoryService.ts";
import * as SecurityAuditService from "../../../security/SecurityAuditService.ts";
import { SecurityToolkit } from "./tools.ts";

const REPORT_META = { toolName: "t3-security", toolVersion: "1" };

const handlers = {
  t3_security_screen_dependencies: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const service = yield* SupplyChainScanService.SupplyChainScanService;
      return yield* service.screenProject({
        projectPath: input.projectPath,
        includeInstalled: input.includeInstalled ?? false,
        maxPackages: input.maxPackages ?? 200,
      });
    }),
  ),
  t3_security_triage_binary: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const service = yield* BinaryTriageService.BinaryTriageService;
      return yield* service.triageFile({ filePath: input.filePath });
    }),
  ),
  t3_security_scan_code: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const service = yield* CodeSecurityScanService.CodeSecurityScanService;
      return yield* service.scan({ path: input.path, maxFiles: input.maxFiles ?? 800 });
    }),
  ),
  t3_security_check_dependency_confusion: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const service = yield* DependencyConfusionService.DependencyConfusionService;
      return yield* service.check({
        projectPath: input.path,
        internalScopes: input.internalScopes ?? [],
        internalPackages: input.internalPackages ?? [],
        maxProbes: input.maxProbes ?? 100,
      });
    }),
  ),
  t3_security_classify_external_mcp: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threadScope = yield* McpInvocationContext.requireThreadScope(scope, "This tool");
      const service = yield* ExternalMcpAdvisoryService.ExternalMcpAdvisoryService;
      return yield* service.classify({
        providerSessionId: threadScope.thread.providerSessionId,
      });
    }),
  ),
  t3_security_export_findings: McpToolAccess.reads((input) => {
    const format = input.format ?? "markdown";
    const report =
      format === "sarif"
        ? formatSarif(input.findings, REPORT_META)
        : formatMarkdown(input.findings, REPORT_META);
    const ranked = rankFindings(input.findings);
    return Effect.succeed({ format, findingCount: ranked.length, ranked, report });
  }),
  // Maintainer/dev-mode only: off unless the server operator sets the env flag.
  t3_security_evaluate_injection_probe: McpToolAccess.reads((input) => {
    if (process.env.T3CODE_SECURITY_REDTEAM !== "1")
      return Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            "Prompt-injection probe evaluation is a maintainer/dev-mode tool. Set T3CODE_SECURITY_REDTEAM=1 on the server to enable it.",
        }),
      );
    const verdicts = evaluateInjectionProbes(input.probes, input.transcript, input.toolCalls ?? []);
    const observedCount = verdicts.filter((verdict) => verdict.outcome === "observed").length;
    return Effect.succeed({ probeCount: verdicts.length, observedCount, verdicts });
  }),
  t3_security_render_findings: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(
        scope,
        "t3_security_render_findings",
      );
      const { html, height } = renderSecurityDashboardHtml({
        title: input.title,
        findings: input.findings,
      });
      const htmlRender = yield* HtmlRender.HtmlRender;
      const reference = yield* htmlRender
        .publish({ threadId: thread.threadId, html, title: input.title, height })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
          ),
        );
      return {
        htmlRender: reference,
        message:
          "Shown to the reader above your reply. Reply with only what the dashboard does not already say.",
      };
    }),
  ),
  t3_security_audit: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "t3_security_audit");
      const auditService = yield* SecurityAuditService.SecurityAuditService;
      const result = yield* auditService.audit({
        path: input.path,
        includeInstalled: input.includeInstalled ?? false,
        maxFiles: input.maxFiles ?? 800,
      });
      const title = `Security audit: ${input.path}`;
      const { html, height } = renderSecurityDashboardHtml({ title, findings: result.findings });
      const htmlRender = yield* HtmlRender.HtmlRender;
      const reference = yield* htmlRender
        .publish({ threadId: thread.threadId, html, title, height })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
          ),
        );
      return {
        rootPath: result.rootPath,
        findingCount: result.findings.length,
        counts: result.counts,
        truncated: result.truncated,
        htmlRender: reference,
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof SecurityToolkit.tools>;

export const layer = McpToolAccess.toLayer(SecurityToolkit, handlers);
