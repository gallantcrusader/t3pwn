import type { BinaryAnalysisCapabilities } from "@t3tools/contracts/engagementScope";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";

export class BinaryAnalysis extends Context.Service<
  BinaryAnalysis,
  {
    readonly capabilities: Effect.Effect<typeof BinaryAnalysisCapabilities.Type>;
  }
>()("t3/security/BinaryAnalysis") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const onPath = Effect.fn("BinaryAnalysis.onPath")(function* (name: string) {
    const candidates = (env.PATH ?? "")
      .split(platform === "win32" ? ";" : ":")
      .filter(Boolean)
      .flatMap((directory) =>
        (platform === "win32" ? [name + ".exe", name + ".cmd", name] : [name]).map((file) =>
          path.join(directory, file),
        ),
      );
    const found = yield* Effect.forEach(
      candidates,
      (file) =>
        fs.stat(file).pipe(
          Effect.map((stat) => stat.type === "File"),
          Effect.orElseSucceed(() => false),
        ),
      { concurrency: 8 },
    );
    return found.some(Boolean);
  });
  const succeeds = Effect.fn("BinaryAnalysis.probe")(function* (command: string, args: string[]) {
    return yield* Effect.scoped(
      spawner
        .spawn(
          ChildProcess.make(command, args, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }),
        )
        .pipe(
          Effect.flatMap((child) => child.exitCode),
          Effect.map((code) => code === 0),
        ),
    ).pipe(
      Effect.timeout("5 seconds"),
      Effect.orElseSucceed(() => false),
    );
  });
  const RuntimeConfig = Schema.fromJsonString(
    Schema.Struct({
      pythonPath: Schema.String,
      ghidraInstallDir: Schema.optionalKey(Schema.String),
      javaHome: Schema.optionalKey(Schema.String),
    }),
  );
  const capabilities = Effect.gen(function* () {
    const config = yield* fs
      .readFileString(
        env.ZERO_0VERSE_RUNTIME_CONFIG ?? path.join(home, ".0", "zeroverse-runtime.json"),
      )
      .pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(RuntimeConfig)),
        Effect.orElseSucceed(() => null),
      );
    const python = config?.pythonPath ?? "python3";
    const ghidraHome = env.GHIDRA_INSTALL_DIR ?? env.GHIDRA_HOME ?? config?.ghidraInstallDir;
    const javaHome = env.JAVA_HOME ?? config?.javaHome;
    const [java, headless, installedGhidra, zeroverse, zeroverseMcp] = yield* Effect.all(
      [
        succeeds(javaHome ? path.join(javaHome, "bin", "java") : "java", ["-version"]),
        onPath("analyzeHeadless"),
        ghidraHome
          ? fs
              .exists(
                path.join(
                  ghidraHome,
                  "support",
                  platform === "win32" ? "analyzeHeadless.bat" : "analyzeHeadless",
                ),
              )
              .pipe(Effect.orElseSucceed(() => false))
          : Effect.succeed(false),
        config === null ? onPath("0verse") : succeeds(python, ["-c", "import zeroverse.cli"]),
        succeeds(python, ["-c", "import zeroverse.mcp"]),
      ],
      { concurrency: "unbounded" },
    );
    return {
      java,
      ghidra: headless || installedGhidra,
      zeroverse,
      zeroverseMcp,
      mcpConfiguration: "provider-native" as const,
    };
  }).pipe(Effect.withSpan("BinaryAnalysis.capabilities"));
  return BinaryAnalysis.of({ capabilities });
});
export const layer = Layer.effect(BinaryAnalysis, make);
