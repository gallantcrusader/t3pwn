import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as SupplyChainScanService from "./SupplyChainScanService.ts";
import * as CodeSecurityScanService from "./CodeSecurityScanService.ts";

export const AuditFinding = Schema.Struct({
  severity: Schema.Literals(["critical", "high", "medium", "low", "info"]),
  category: Schema.String,
  title: Schema.String,
  location: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
});
export type AuditFinding = typeof AuditFinding.Type;

export const SecurityAuditResult = Schema.Struct({
  rootPath: Schema.String,
  findings: Schema.Array(AuditFinding),
  counts: Schema.Struct({
    critical: Schema.Int,
    high: Schema.Int,
    medium: Schema.Int,
    low: Schema.Int,
    info: Schema.Int,
  }),
  truncated: Schema.Boolean,
});
export type SecurityAuditResult = typeof SecurityAuditResult.Type;

interface AuditInput {
  readonly path: string;
  readonly includeInstalled: boolean;
  readonly maxFiles: number;
}

const SEVERITY_ORDER: ReadonlyArray<AuditFinding["severity"]> = [
  "critical",
  "high",
  "medium",
  "low",
  "info",
];

export class SecurityAuditService extends Context.Service<
  SecurityAuditService,
  {
    readonly audit: (
      input: AuditInput,
    ) => Effect.Effect<SecurityAuditResult, OrchestratorMcpFailure>;
  }
>()("t3/security/SecurityAuditService") {}

const make = Effect.gen(function* () {
  const supplyChain = yield* SupplyChainScanService.SupplyChainScanService;
  const codeScan = yield* CodeSecurityScanService.CodeSecurityScanService;

  const audit: SecurityAuditService["Service"]["audit"] = Effect.fn("SecurityAuditService.audit")(
    function* (input) {
      // A project without a package.json is still worth a code scan, so a
      // supply-chain failure (no manifest) degrades to no supply-chain findings.
      const supply = yield* supplyChain
        .screenProject({
          projectPath: input.path,
          includeInstalled: input.includeInstalled,
          maxPackages: 200,
        })
        .pipe(Effect.orElseSucceed(() => ({ findings: [] as const, truncated: false })));
      const code = yield* codeScan.scan({ path: input.path, maxFiles: input.maxFiles });

      const findings: AuditFinding[] = [
        ...supply.findings.map((finding): AuditFinding => ({
          severity: finding.severity,
          category: "supply-chain",
          title: finding.title,
          location: finding.package,
          detail: finding.detail,
        })),
        ...code.findings.map((finding): AuditFinding => ({
          severity: finding.severity,
          category: finding.category,
          title: finding.title,
          location: `${finding.file}:${finding.line}`,
          detail: finding.detail,
        })),
      ];
      findings.sort(
        (a, b) =>
          SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
          a.category.localeCompare(b.category) ||
          a.title.localeCompare(b.title),
      );

      const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
      for (const finding of findings) counts[finding.severity] += 1;

      return {
        rootPath: input.path,
        findings,
        counts,
        truncated: code.truncated,
      } satisfies SecurityAuditResult;
    },
  );

  return SecurityAuditService.of({ audit });
});

export const layer: Layer.Layer<
  SecurityAuditService,
  never,
  SupplyChainScanService.SupplyChainScanService | CodeSecurityScanService.CodeSecurityScanService
> = Layer.effect(SecurityAuditService, make);
