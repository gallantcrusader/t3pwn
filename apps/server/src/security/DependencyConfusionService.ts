import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { isInternalPackageName } from "@t3tools/shared/dependencyConfusion";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

export const DependencyConfusionFinding = Schema.Struct({
  severity: Schema.Literal("high"),
  package: Schema.String,
  title: Schema.String,
  detail: Schema.String,
});

export const DependencyConfusionResult = Schema.Struct({
  rootPath: Schema.String,
  internalDependencies: Schema.Int,
  probed: Schema.Int,
  findings: Schema.Array(DependencyConfusionFinding),
  truncated: Schema.Boolean,
});
export type DependencyConfusionResult = typeof DependencyConfusionResult.Type;

interface CheckInput {
  readonly projectPath: string;
  readonly internalScopes: ReadonlyArray<string>;
  readonly internalPackages: ReadonlyArray<string>;
  readonly maxProbes: number;
}

const MAX_PROBES_CAP = 200;
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

function dependencyNames(text: string): ReadonlyArray<string> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  if (typeof raw !== "object" || raw === null) return [];
  const record = raw as Record<string, unknown>;
  const names = new Set<string>();
  for (const field of DEPENDENCY_FIELDS) {
    const value = record[field];
    if (typeof value === "object" && value !== null)
      for (const name of Object.keys(value as Record<string, unknown>)) names.add(name);
  }
  return [...names];
}

/** The registry packument URL; a scoped name encodes only its slash. */
function registryUrl(name: string): string {
  return `https://registry.npmjs.org/${name.startsWith("@") ? name.replace(/\//g, "%2f") : encodeURIComponent(name)}`;
}

export class DependencyConfusionService extends Context.Service<
  DependencyConfusionService,
  {
    readonly check: (
      input: CheckInput,
    ) => Effect.Effect<DependencyConfusionResult, OrchestratorMcpFailure>;
  }
>()("t3/security/DependencyConfusionService") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const client = yield* HttpClient.HttpClient;

  // True only on a definite public 200; any error or non-200 fails soft to false, so a
  // probe failure never invents a finding.
  const existsPublicly = (name: string): Effect.Effect<boolean> =>
    client.execute(HttpClientRequest.get(registryUrl(name))).pipe(
      Effect.map((response) => response.status === 200),
      Effect.orElseSucceed(() => false),
    );

  const check: DependencyConfusionService["Service"]["check"] = Effect.fn(
    "DependencyConfusionService.check",
  )(function* (input) {
    const manifestText = yield* fileSystem
      .readFileString(path.join(input.projectPath, "package.json"))
      .pipe(Effect.option);
    if (manifestText._tag === "None")
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `No readable package.json at ${input.projectPath}.`,
      });
    if (input.internalScopes.length === 0 && input.internalPackages.length === 0)
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message:
          "Pass internalScopes and/or internalPackages so the check knows which names are private.",
      });

    const internal = dependencyNames(manifestText.value)
      .filter((name) => isInternalPackageName(name, input.internalScopes, input.internalPackages))
      .sort();
    const budget = Math.min(Math.max(1, input.maxProbes), MAX_PROBES_CAP);
    const truncated = internal.length > budget;
    const probedNames = truncated ? internal.slice(0, budget) : internal;

    const findings = yield* Effect.forEach(
      probedNames,
      (name) =>
        existsPublicly(name).pipe(
          Effect.map((exists) =>
            exists
              ? {
                  severity: "high" as const,
                  package: name,
                  title: `Dependency-confusion exposure: internal package ${name} also exists on the public npm registry`,
                  detail: `${name} is declared private (it matched the configured internal scopes/names), yet a package with the same name is published publicly. If a build ever resolves it from the public registry instead of your private feed, it pulls attacker-controlled code. Claim the name publicly and pin the scope to your internal feed.`,
                }
              : undefined,
          ),
        ),
      { concurrency: 6 },
    );

    return {
      rootPath: input.projectPath,
      internalDependencies: internal.length,
      probed: probedNames.length,
      findings: findings.filter(
        (finding): finding is NonNullable<typeof finding> => finding !== undefined,
      ),
      truncated,
    } satisfies DependencyConfusionResult;
  });

  return DependencyConfusionService.of({ check });
});

export const layer: Layer.Layer<
  DependencyConfusionService,
  never,
  FileSystem.FileSystem | Path.Path | HttpClient.HttpClient
> = Layer.effect(DependencyConfusionService, make);
