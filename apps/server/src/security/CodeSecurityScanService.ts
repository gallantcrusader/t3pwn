import { OrchestratorMcpFailure } from "@t3tools/contracts";
import {
  CODE_SECURITY_EXTENSIONS,
  scanSourceForInsecureCode,
} from "@t3tools/shared/codeSecurityHeuristics";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

export const CodeSecurityFinding = Schema.Struct({
  detector: Schema.String,
  category: Schema.Literals(["crypto-misuse", "unsafe-deserialization", "code-injection"]),
  severity: Schema.Literals(["critical", "high"]),
  title: Schema.String,
  detail: Schema.String,
  file: Schema.String,
  line: Schema.Int,
  snippet: Schema.String,
});

export const CodeSecurityScanResult = Schema.Struct({
  rootPath: Schema.String,
  filesScanned: Schema.Int,
  findings: Schema.Array(CodeSecurityFinding),
  truncated: Schema.Boolean,
});
export type CodeSecurityScanResult = typeof CodeSecurityScanResult.Type;

interface ScanInput {
  readonly path: string;
  readonly maxFiles: number;
}

const MAX_FILES_CAP = 2000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".t3",
  ".next",
  ".turbo",
  "vendor",
]);

const SEVERITY_ORDER: Readonly<Record<"critical" | "high", number>> = { critical: 0, high: 1 };

export class CodeSecurityScanService extends Context.Service<
  CodeSecurityScanService,
  {
    readonly scan: (
      input: ScanInput,
    ) => Effect.Effect<CodeSecurityScanResult, OrchestratorMcpFailure>;
  }
>()("t3/security/CodeSecurityScanService") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const collectFiles = Effect.fn("CodeSecurityScanService.collectFiles")(function* (
    root: string,
    budget: number,
  ) {
    const out: string[] = [];
    // fnUntraced: one span per directory would flood traces on a deep tree.
    const walk: (current: string) => Effect.Effect<void> = Effect.fnUntraced(function* (
      current: string,
    ) {
      if (out.length >= budget) return;
      const entries = yield* fileSystem
        .readDirectory(current)
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
      for (const name of [...entries].sort()) {
        if (out.length >= budget) break;
        const full = path.join(current, name);
        const info = yield* fileSystem.stat(full).pipe(Effect.option);
        if (info._tag === "None") continue;
        if (info.value.type === "Directory") {
          if (!IGNORED_DIRS.has(name) && !name.startsWith(".")) yield* walk(full);
        } else if (
          info.value.type === "File" &&
          CODE_SECURITY_EXTENSIONS.has(path.extname(name)) &&
          Number(info.value.size) <= MAX_FILE_BYTES
        ) {
          out.push(full);
        }
      }
    });
    yield* walk(root);
    return out;
  });

  const scan: CodeSecurityScanService["Service"]["scan"] = Effect.fn(
    "CodeSecurityScanService.scan",
  )(function* (input) {
    const rootInfo = yield* fileSystem.stat(input.path).pipe(Effect.option);
    if (rootInfo._tag === "None")
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `No readable file or directory at ${input.path}.`,
      });
    const budget = Math.min(Math.max(1, input.maxFiles), MAX_FILES_CAP);
    const files =
      rootInfo.value.type === "Directory"
        ? yield* collectFiles(input.path, budget + 1)
        : [input.path];
    const truncated = files.length > budget;
    const scanned = truncated ? files.slice(0, budget) : files;

    const findings: Array<typeof CodeSecurityFinding.Type> = [];
    for (const file of scanned) {
      const text = yield* fileSystem.readFileString(file).pipe(Effect.option);
      if (text._tag === "None") continue;
      const relative = path.relative(input.path, file) || path.basename(file);
      for (const hit of scanSourceForInsecureCode(text.value))
        findings.push({ ...hit, file: relative });
    }
    findings.sort(
      (a, b) =>
        SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
        a.file.localeCompare(b.file) ||
        a.line - b.line,
    );

    return {
      rootPath: input.path,
      filesScanned: scanned.length,
      findings,
      truncated,
    } satisfies CodeSecurityScanResult;
  });

  return CodeSecurityScanService.of({ scan });
});

export const layer: Layer.Layer<CodeSecurityScanService, never, FileSystem.FileSystem | Path.Path> =
  Layer.effect(CodeSecurityScanService, make);
