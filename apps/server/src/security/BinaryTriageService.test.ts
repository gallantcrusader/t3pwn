import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as BinaryTriageService from "./BinaryTriageService.ts";

const TestLayer = BinaryTriageService.layer.pipe(Layer.provideMerge(NodeServices.layer));

const writeFile = Effect.fn("test.writeFile")(function* (name: string, bytes: Uint8Array) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-triage-" });
  const full = path.join(root, name);
  yield* fileSystem.writeFile(full, bytes);
  return full;
});

it.effect("triages an ELF file on disk", () =>
  Effect.gen(function* () {
    const elf = new Uint8Array(64);
    elf.set([0x7f, 0x45, 0x4c, 0x46], 0);
    elf[4] = 2; // 64-bit
    elf[5] = 1; // little-endian
    new DataView(elf.buffer).setUint16(18, 62, true); // x86-64
    const full = yield* writeFile("sample.bin", elf);
    const service = yield* BinaryTriageService.BinaryTriageService;
    const result = yield* service.triageFile({ filePath: full });
    expect(result.format).toBe("elf");
    expect(result.bits).toBe(64);
    expect(result.arch).toBe("x86-64");
    expect(result.filePath).toBe(full);
  }).pipe(Effect.scoped, Effect.provide(TestLayer)),
);

it.effect("fails with invalid_request for a missing file", () =>
  Effect.gen(function* () {
    const service = yield* BinaryTriageService.BinaryTriageService;
    const outcome = yield* service
      .triageFile({ filePath: "/does/not/exist.bin" })
      .pipe(Effect.flip);
    expect(outcome.code).toBe("invalid_request");
  }).pipe(Effect.scoped, Effect.provide(TestLayer)),
);

it.effect("fails with invalid_request for an empty file", () =>
  Effect.gen(function* () {
    const full = yield* writeFile("empty.bin", new Uint8Array(0));
    const service = yield* BinaryTriageService.BinaryTriageService;
    const outcome = yield* service.triageFile({ filePath: full }).pipe(Effect.flip);
    expect(outcome.code).toBe("invalid_request");
  }).pipe(Effect.scoped, Effect.provide(TestLayer)),
);
