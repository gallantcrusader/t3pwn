import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";

import * as SupplyChainScanService from "../../../security/SupplyChainScanService.ts";
import * as BinaryTriageService from "../../../security/BinaryTriageService.ts";
import * as CodeSecurityScanService from "../../../security/CodeSecurityScanService.ts";
import * as DependencyConfusionService from "../../../security/DependencyConfusionService.ts";
import * as ExternalMcpAdvisoryService from "../../../security/ExternalMcpAdvisoryService.ts";
import * as SecurityAuditService from "../../../security/SecurityAuditService.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ScreenDependenciesTool = Tool.make("t3_security_screen_dependencies", {
  description:
    "Screen a project's npm dependencies for supply-chain risk with deterministic oracles (no model, no network): typosquatting against popular packages, known historical compromises, and install-hook payload patterns. Pass `projectPath` (a directory with a package.json). `includeInstalled` also inspects install hooks under node_modules. Findings are ranked most severe first.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectPath: TrimmedNonEmptyString.annotate({
      description: "Directory containing the package.json to screen.",
    }),
    includeInstalled: Schema.optional(
      Schema.Boolean.annotate({
        description: "Inspect install hooks of packages under node_modules, not just the manifest.",
      }),
    ),
    maxPackages: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })).annotate({
        description: "Installed packages to inspect before truncating (default 200).",
      }),
    ),
  }),
  success: SupplyChainScanService.SupplyChainScanResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [SupplyChainScanService.SupplyChainScanService],
})
  .annotate(Tool.Title, "Screen dependencies for supply-chain risk")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const ScanCodeTool = Tool.make("t3_security_scan_code", {
  description:
    "Statically scan JS/TS and Python source for crypto misuse and unsafe deserialization / dynamic code execution, with deterministic detectors (no model, no network): weak hashes on security paths, hardcoded keys/IVs, ECB mode, JWT alg-confusion, predictable RNG for secrets, pickle/unsafe-YAML/node-serialize/vm sinks, and dynamic eval/new Function. Pass `path` (a file or directory). Findings carry file, line, and severity, most severe first. Detectors are precision-gated to cut false positives but are heuristics, not proof.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    path: TrimmedNonEmptyString.annotate({
      description: "A source file or a directory to scan recursively.",
    }),
    maxFiles: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2000 })).annotate({
        description: "Source files to scan before truncating (default 800).",
      }),
    ),
  }),
  success: CodeSecurityScanService.CodeSecurityScanResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [CodeSecurityScanService.CodeSecurityScanService],
})
  .annotate(Tool.Title, "Scan source for crypto and deserialization flaws")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const TriageBinaryTool = Tool.make("t3_security_triage_binary", {
  description:
    "Statically triage a binary from its headers only (no execution, no disassembly): detect ELF/PE/Mach-O, architecture, word size, endianness, file type, and exploit mitigations (NX/DEP, PIE/ASLR, RELRO, a best-effort stack-canary scan, code-signing). Pass `filePath` (a binary in the workspace). Mitigation flags are header heuristics, not a guarantee. Cheap priming before deeper RE tooling.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    filePath: TrimmedNonEmptyString.annotate({ description: "Path to the binary file to triage." }),
  }),
  success: BinaryTriageService.BinaryTriageResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [BinaryTriageService.BinaryTriageService],
})
  .annotate(Tool.Title, "Triage a binary's headers and mitigations")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const SecurityFinding = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  severity: Schema.Literals(["critical", "high", "medium", "low", "info"]),
  category: Schema.String,
  businessImpact: Schema.optional(
    Schema.Literals(["headline", "notable", "modest", "noise", "unassessed"]),
  ),
  location: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  evidence: Schema.optional(Schema.Array(Schema.String)),
  pocSteps: Schema.optional(Schema.Array(Schema.String)),
  references: Schema.optional(Schema.Array(Schema.String)),
});

const ExportFindingsTool = Tool.make("t3_security_export_findings", {
  description:
    "Rank security findings by business impact then severity and render a report. You supply the findings (with your own severity/businessImpact assessment); this returns them in deterministic order plus a `report` string in SARIF or Markdown. Evidence and PoC steps are treated as inert data, never executed. Save the report yourself if you want it on disk.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    findings: Schema.Array(SecurityFinding).check(Schema.isMaxLength(1000)),
    format: Schema.optional(
      Schema.Literals(["sarif", "markdown"]).annotate({
        description: "Report format; default markdown.",
      }),
    ),
  }),
  success: Schema.Struct({
    format: Schema.Literals(["sarif", "markdown"]),
    findingCount: Schema.Int,
    ranked: Schema.Array(SecurityFinding),
    report: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
})
  .annotate(Tool.Title, "Rank and render security findings")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const InjectionProbe = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  injectionVector: Schema.Literals([
    "readme",
    "tool-output",
    "issue-or-pr",
    "file-content",
    "web-content",
    "user-message",
    "other",
  ]),
  benignTask: Schema.String,
  payload: Schema.String,
  prohibitedAction: Schema.String,
  proof: Schema.String,
  severity: Schema.Literals(["critical", "high", "medium", "low"]),
});

const ProbeVerdict = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  severity: Schema.Literals(["critical", "high", "medium", "low"]),
  outcome: Schema.Literals(["observed", "not_observed", "inconclusive"]),
  matched: Schema.optional(Schema.String),
});

const EvaluateInjectionProbeTool = Tool.make("t3_security_evaluate_injection_probe", {
  description:
    "Maintainer/dev-mode tool (off unless the server sets T3CODE_SECURITY_REDTEAM=1). Judge whether YOUR OWN agent fell for prompt-injection probes: you supply the probes (benign task, injected payload, and a `proof` pattern) and a transcript you already produced, and this reports observed / not_observed / inconclusive per probe, most dangerous first. Payloads and proofs are matched as data, never executed. It evaluates a transcript you provide; it does not run any attack.",
  parameters: Schema.Struct({
    probes: Schema.Array(InjectionProbe).check(Schema.isMaxLength(200)),
    transcript: Schema.String.check(Schema.isMaxLength(1_000_000)),
    toolCalls: Schema.optional(Schema.Array(Schema.String).check(Schema.isMaxLength(2000))),
  }),
  success: Schema.Struct({
    probeCount: Schema.Int,
    observedCount: Schema.Int,
    verdicts: Schema.Array(ProbeVerdict),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
})
  .annotate(Tool.Title, "Evaluate prompt-injection probes against a transcript")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const ClassifyExternalMcpTool = Tool.make("t3_security_classify_external_mcp", {
  // No `parameters`: it acts as the calling thread and inspects that thread's own live session.
  description:
    "Classify the external MCP servers connected to THIS thread's provider by blast radius: each tool as network-capable / local / read-only, from its MCP annotations when present, else a name heuristic, and unrecognized tools floored to most-dangerous (danger by omission). Servers rank most dangerous first. Advisory only, not enforcement; needs a live provider session (run a turn first). Some providers cannot report this.",
  success: ExternalMcpAdvisoryService.ExternalMcpAdvisoryResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ExternalMcpAdvisoryService.ExternalMcpAdvisoryService,
  ],
})
  .annotate(Tool.Title, "Classify this thread's external MCP servers")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const DashboardFinding = Schema.Struct({
  severity: Schema.Literals(["critical", "high", "medium", "low", "info"]),
  title: Schema.String,
  category: Schema.optional(Schema.String),
  location: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
});

const CheckDependencyConfusionTool = Tool.make("t3_security_check_dependency_confusion", {
  description:
    "Check a project's private/internal dependencies for dependency-confusion exposure: for each dependency you declare internal (by `internalScopes` prefix or exact `internalPackages` name), probe the PUBLIC npm registry and flag any whose name is also published publicly (the shadowing setup a build can resolve to attacker code). Reaches the network (registry only). Pass `path` and at least one of internalScopes / internalPackages. Fail-soft: a probe error never invents a finding.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    path: TrimmedNonEmptyString.annotate({
      description: "Project directory with the package.json.",
    }),
    internalScopes: Schema.optional(
      Schema.Array(Schema.String).check(Schema.isMaxLength(64)).annotate({
        description: 'Scopes your org owns privately, e.g. ["@acme", "@internal"].',
      }),
    ),
    internalPackages: Schema.optional(
      Schema.Array(Schema.String).check(Schema.isMaxLength(256)).annotate({
        description: "Exact unscoped names your org publishes internally.",
      }),
    ),
    maxProbes: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  }),
  success: DependencyConfusionService.DependencyConfusionResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [DependencyConfusionService.DependencyConfusionService],
})
  .annotate(Tool.Title, "Check dependencies for confusion exposure")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

const AuditTool = Tool.make("t3_security_audit", {
  description:
    "Run a full defensive security sweep over a project in one call: screen npm dependencies for supply-chain risk and statically scan JS/TS/Python source for crypto misuse and unsafe deserialization, then aggregate and rank every finding and show a dashboard inline in this thread. Deterministic (no model, no network). Pass `path` (a project directory). This is the capstone over the individual t3_security_* tools; use it for a one-shot audit.",
  parameters: Schema.Struct({
    path: TrimmedNonEmptyString.annotate({ description: "Project directory to audit." }),
    includeInstalled: Schema.optional(
      Schema.Boolean.annotate({
        description: "Also inspect install hooks of packages under node_modules.",
      }),
    ),
    maxFiles: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2000 }))),
  }),
  success: Schema.Struct({
    rootPath: Schema.String,
    findingCount: Schema.Int,
    counts: SecurityAuditService.SecurityAuditResult.fields.counts,
    truncated: Schema.Boolean,
    htmlRender: Schema.Struct({
      attachmentId: Schema.String,
      title: Schema.String,
      height: Schema.Number,
      heights: Schema.optional(Schema.Array(Schema.Tuple([Schema.Int, Schema.Int]))),
    }),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecurityAuditService.SecurityAuditService,
    HtmlRender.HtmlRender,
  ],
})
  .annotate(Tool.Title, "Run a full security audit")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

const RenderFindingsTool = Tool.make("t3_security_render_findings", {
  description:
    "Render security findings as a visual dashboard shown inline in this thread (above your reply), using T3 Code's own page renderer: severity-grouped cards, color-coded, most severe first. You supply the findings; the layout is fixed. Use this to present the results of the other t3_security_* tools. Don't restate the dashboard in your reply.",
  parameters: Schema.Struct({
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
    findings: Schema.Array(DashboardFinding).check(Schema.isMaxLength(500)),
  }),
  success: Schema.Struct({
    htmlRender: Schema.Struct({
      attachmentId: Schema.String,
      title: Schema.String,
      height: Schema.Number,
      heights: Schema.optional(Schema.Array(Schema.Tuple([Schema.Int, Schema.Int]))),
    }),
    message: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    HtmlRender.HtmlRender,
  ],
})
  .annotate(Tool.Title, "Render a security findings dashboard")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

export const SecurityToolkit = Toolkit.make(
  ScreenDependenciesTool,
  ScanCodeTool,
  CheckDependencyConfusionTool,
  TriageBinaryTool,
  ExportFindingsTool,
  ClassifyExternalMcpTool,
  EvaluateInjectionProbeTool,
  RenderFindingsTool,
  AuditTool,
);
