import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { binaryTriage } from "@t3tools/shared/binaryTriage";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

const BinaryMitigations = Schema.Struct({
  nx: Schema.NullOr(Schema.Boolean),
  pie: Schema.NullOr(Schema.Boolean),
  relro: Schema.NullOr(Schema.Literals(["none", "partial", "full"])),
  stackCanary: Schema.NullOr(Schema.Boolean),
  signed: Schema.NullOr(Schema.Boolean),
});

export const BinaryTriageResult = Schema.Struct({
  filePath: Schema.String,
  format: Schema.Literals(["elf", "pe", "macho", "macho-fat", "unknown"]),
  bits: Schema.NullOr(Schema.Literals([32, 64])),
  endianness: Schema.NullOr(Schema.Literals(["little", "big"])),
  arch: Schema.NullOr(Schema.String),
  type: Schema.NullOr(Schema.String),
  mitigations: BinaryMitigations,
  notes: Schema.Array(Schema.String),
});
export type BinaryTriageResult = typeof BinaryTriageResult.Type;

/** Only the leading bytes are needed; a cap bounds memory on a hostile path. */
const MAX_TRIAGE_BYTES = 64 * 1024 * 1024;

export class BinaryTriageService extends Context.Service<
  BinaryTriageService,
  {
    readonly triageFile: (input: {
      readonly filePath: string;
    }) => Effect.Effect<BinaryTriageResult, OrchestratorMcpFailure>;
  }
>()("t3/security/BinaryTriageService") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;

  const triageFile: BinaryTriageService["Service"]["triageFile"] = Effect.fn(
    "BinaryTriageService.triageFile",
  )(function* (input) {
    const info = yield* fileSystem.stat(input.filePath).pipe(Effect.option);
    if (info._tag === "None")
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `No readable file at ${input.filePath}.`,
      });
    if (info.value.type !== "File")
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `${input.filePath} is not a regular file.`,
      });
    const size = Number(info.value.size);
    if (size === 0)
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `${input.filePath} is empty.`,
      });
    if (size > MAX_TRIAGE_BYTES)
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `${input.filePath} is larger than the ${MAX_TRIAGE_BYTES}-byte triage cap.`,
      });
    const bytes = yield* fileSystem
      .readFile(input.filePath)
      .pipe(
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
        ),
      );
    return { filePath: input.filePath, ...binaryTriage(bytes) } satisfies BinaryTriageResult;
  });

  return BinaryTriageService.of({ triageFile });
});

export const layer: Layer.Layer<BinaryTriageService, never, FileSystem.FileSystem> = Layer.effect(
  BinaryTriageService,
  make,
);
