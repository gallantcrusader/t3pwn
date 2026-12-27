import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as BinaryAnalysis from "./BinaryAnalysis.ts";

it.effect(
  "reports missing tools and detects a setup runtime without requiring its CLI on PATH",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const config = path.join(root, "runtime.json");
        const ghidra = path.join(root, "ghidra");
        const python = path.join(root, "python");
        let installed = false;
        const spawner = ChildProcessSpawner.make((command) => {
          if (!ChildProcess.isStandardCommand(command)) return Effect.die("Unexpected pipeline");
          const works =
            installed &&
            (command.command === python ||
              command.command === path.join(root, "jdk", "bin", "java"));
          return Effect.succeed(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(1),
              exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(works ? 0 : 1)),
              exitStatus: Effect.succeed({
                _tag: "Exited",
                code: ChildProcessSpawner.ExitCode(works ? 0 : 1),
              }),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.empty,
              stderr: Stream.empty,
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            }),
          );
        });
        const read = BinaryAnalysis.BinaryAnalysis.use((service) => service.capabilities).pipe(
          Effect.provide(BinaryAnalysis.layer),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(HostProcess.Environment, {
            PATH: root,
            ZERO_0VERSE_RUNTIME_CONFIG: config,
          }),
          Effect.provideService(HostProcess.Platform, "darwin"),
        );
        expect(yield* read).toEqual({
          java: false,
          ghidra: false,
          zeroverse: false,
          zeroverseMcp: false,
          mcpConfiguration: "provider-native",
        });
        yield* fs.makeDirectory(path.join(ghidra, "support"), { recursive: true });
        yield* fs.writeFileString(path.join(ghidra, "support", "analyzeHeadless"), "fixture");
        yield* fs.writeFileString(
          config,
          JSON.stringify({
            pythonPath: python,
            ghidraInstallDir: ghidra,
            javaHome: path.join(root, "jdk"),
          }),
        );
        installed = true;
        expect(yield* read).toEqual({
          java: true,
          ghidra: true,
          zeroverse: true,
          zeroverseMcp: true,
          mcpConfiguration: "provider-native",
        });
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);
