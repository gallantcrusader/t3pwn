import { OrchestratorMcpFailure } from "@t3tools/contracts";
import {
  INSTALL_HOOK_NAMES,
  SUPPLY_CHAIN_SEVERITY_ORDER,
  checkKnownCompromisedPackage,
  checkTyposquat,
  isTrivialInstallHook,
  referencedInstallScript,
  scanInstallText,
  type SuspiciousPatternMatch,
} from "@t3tools/shared/supplyChainHeuristics";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const SupplyChainFinding = Schema.Struct({
  kind: Schema.Literals(["typosquat", "known-compromise", "install-hook"]),
  severity: Schema.Literals(["critical", "high", "medium", "low"]),
  relation: Schema.Literals(["root", "dependency", "installed"]),
  package: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  references: Schema.Array(Schema.String),
});
type SupplyChainFinding = typeof SupplyChainFinding.Type;

export const SupplyChainScanResult = Schema.Struct({
  projectPath: Schema.String,
  packagesScreened: Schema.Int,
  findings: Schema.Array(SupplyChainFinding),
  truncated: Schema.Boolean,
});
export type SupplyChainScanResult = typeof SupplyChainScanResult.Type;

interface ScreenProjectInput {
  readonly projectPath: string;
  /** Also inspect the install hooks of packages already under `node_modules`. */
  readonly includeInstalled: boolean;
  /** Distinct installed packages to inspect before truncating; capped by the service. */
  readonly maxPackages: number;
}

const MAX_INSTALLED_PACKAGES = 500;

export class SupplyChainScanService extends Context.Service<
  SupplyChainScanService,
  {
    readonly screenProject: (
      input: ScreenProjectInput,
    ) => Effect.Effect<SupplyChainScanResult, OrchestratorMcpFailure>;
  }
>()("t3/security/SupplyChainScanService") {}

interface ParsedManifest {
  readonly name: string | undefined;
  readonly version: string | undefined;
  readonly scripts: Record<string, string>;
  readonly dependencyNames: ReadonlyArray<string>;
}

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

function parseManifest(text: string): ParsedManifest | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const stringRecord = (value: unknown): Record<string, string> => {
    if (typeof value !== "object" || value === null) return {};
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  };
  const names = new Set<string>();
  for (const field of DEPENDENCY_FIELDS) {
    for (const name of Object.keys(stringRecord(record[field]))) names.add(name);
  }
  return {
    name: typeof record.name === "string" ? record.name : undefined,
    version: typeof record.version === "string" ? record.version : undefined,
    scripts: stringRecord(record.scripts),
    dependencyNames: [...names],
  };
}

function nameFindings(
  packageName: string,
  relation: SupplyChainFinding["relation"],
): SupplyChainFinding[] {
  const findings: SupplyChainFinding[] = [];
  const known = checkKnownCompromisedPackage(packageName);
  if (known !== null) {
    findings.push({
      kind: "known-compromise",
      severity: known.severity,
      relation,
      package: packageName,
      title: `${packageName} has a known supply-chain compromise in its release lineage`,
      detail: `${known.summary} This is package-lineage intelligence, not proof the resolved version is malicious; escalate for manual review.`,
      references: known.references,
    });
  }
  const typo = checkTyposquat(packageName);
  if (typo !== null) {
    findings.push({
      kind: "typosquat",
      severity: typo.distance === 1 ? "critical" : "high",
      relation,
      package: packageName,
      title: `${packageName} is ${typo.distance === 1 ? "1 edit" : `${typo.distance} edits`} from the popular package ${typo.target}`,
      detail: `Damerau-Levenshtein distance ${typo.distance} from ${typo.target}. Typosquatting is the dominant npm supply-chain vector; confirm the publisher matches ${typo.target} before use.`,
      references: [],
    });
  }
  return findings;
}

/** Severity, then package name, then kind: a reproducible order independent of walk order. */
function rank(a: SupplyChainFinding, b: SupplyChainFinding): number {
  const bySeverity =
    SUPPLY_CHAIN_SEVERITY_ORDER[a.severity] - SUPPLY_CHAIN_SEVERITY_ORDER[b.severity];
  if (bySeverity !== 0) return bySeverity;
  const byPackage = a.package.localeCompare(b.package);
  if (byPackage !== 0) return byPackage;
  return a.kind.localeCompare(b.kind);
}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const readText = (filePath: string) => fileSystem.readFileString(filePath).pipe(Effect.option);

  const installHookFinding = Effect.fn("SupplyChainScanService.installHookFinding")(function* (
    packageDir: string,
    packageLabel: string,
    manifest: ParsedManifest,
    relation: SupplyChainFinding["relation"],
  ) {
    const declaredHooks: Array<{ readonly name: string; readonly command: string }> = [];
    const matches: SuspiciousPatternMatch[] = [];
    for (const hookName of INSTALL_HOOK_NAMES) {
      const command = manifest.scripts[hookName];
      if (command === undefined || command.length === 0 || isTrivialInstallHook(command)) continue;
      declaredHooks.push({ name: hookName, command });
      matches.push(...scanInstallText(command, `package.json#scripts.${hookName}`));
      const scriptRel = referencedInstallScript(command);
      if (scriptRel === null) continue;
      const scriptText = yield* readText(path.join(packageDir, scriptRel));
      if (scriptText._tag === "Some") matches.push(...scanInstallText(scriptText.value, scriptRel));
    }
    if (declaredHooks.length === 0 || matches.length === 0) return undefined;
    const hookList = declaredHooks.map((hook) => `${hook.name}: ${hook.command}`).join("; ");
    const matchList = matches
      .slice(0, 10)
      .map((match) => `[${match.source}] ${match.label}`)
      .join("; ");
    return {
      kind: "install-hook",
      severity: "high",
      relation,
      package: packageLabel,
      title: `${packageLabel} runs install hooks matching ${matches.length} suspicious pattern${matches.length === 1 ? "" : "s"}`,
      detail: `Install hooks execute on every install. Declared: ${hookList}. Matched: ${matchList}.`,
      references: [],
    } satisfies SupplyChainFinding;
  });

  const screenProject: SupplyChainScanService["Service"]["screenProject"] = Effect.fn(
    "SupplyChainScanService.screenProject",
  )(function* (input) {
    const projectPath = input.projectPath;
    const manifestPath = path.join(projectPath, "package.json");
    const manifestText = yield* readText(manifestPath);
    if (manifestText._tag === "None")
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `No readable package.json at ${projectPath}.`,
      });
    const manifest = parseManifest(manifestText.value);
    if (manifest === null)
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `package.json at ${projectPath} is not valid JSON.`,
      });

    const findings: SupplyChainFinding[] = [];
    let packagesScreened = 1;

    const rootLabel = manifest.name ?? "(this project)";
    if (manifest.name !== undefined) findings.push(...nameFindings(manifest.name, "root"));
    const rootHook = yield* installHookFinding(projectPath, rootLabel, manifest, "root");
    if (rootHook !== undefined) findings.push(rootHook);

    for (const name of manifest.dependencyNames) {
      packagesScreened += 1;
      findings.push(...nameFindings(name, "dependency"));
    }

    let truncated = false;
    if (input.includeInstalled) {
      const nodeModules = path.join(projectPath, "node_modules");
      const budget = Math.min(Math.max(0, input.maxPackages), MAX_INSTALLED_PACKAGES);
      const entries = yield* fileSystem
        .readDirectory(nodeModules)
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
      // node_modules is flat for hoisted installs; scoped packages nest one level.
      const packageDirs: Array<{ readonly label: string; readonly dir: string }> = [];
      for (const entry of [...entries].sort()) {
        if (entry.startsWith(".")) continue;
        const entryDir = path.join(nodeModules, entry);
        if (entry.startsWith("@")) {
          const scoped = yield* fileSystem
            .readDirectory(entryDir)
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
          for (const sub of [...scoped].sort())
            packageDirs.push({ label: `${entry}/${sub}`, dir: path.join(entryDir, sub) });
        } else {
          packageDirs.push({ label: entry, dir: entryDir });
        }
      }
      for (const pkg of packageDirs) {
        if (packagesScreened - 1 - manifest.dependencyNames.length >= budget) {
          truncated = true;
          break;
        }
        const installedText = yield* readText(path.join(pkg.dir, "package.json"));
        if (installedText._tag === "None") continue;
        const installedManifest = parseManifest(installedText.value);
        if (installedManifest === null) continue;
        packagesScreened += 1;
        findings.push(...nameFindings(pkg.label, "installed"));
        const hook = yield* installHookFinding(pkg.dir, pkg.label, installedManifest, "installed");
        if (hook !== undefined) findings.push(hook);
      }
    }

    return {
      projectPath,
      packagesScreened,
      findings: [...findings].sort(rank),
      truncated,
    } satisfies SupplyChainScanResult;
  });

  return SupplyChainScanService.of({ screenProject });
});

export const layer: Layer.Layer<SupplyChainScanService, never, FileSystem.FileSystem | Path.Path> =
  Layer.effect(SupplyChainScanService, make);
