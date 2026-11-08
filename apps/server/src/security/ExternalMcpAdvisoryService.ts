import { OrchestratorMcpFailure, ProviderSessionId } from "@t3tools/contracts";
import { classifyMcpServers } from "@t3tools/shared/mcpBlastRadius";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";

const McpToolBlastRadius = Schema.Struct({
  name: Schema.String,
  networkCapable: Schema.Boolean,
  localScope: Schema.Boolean,
  readOnly: Schema.Boolean,
  basis: Schema.Literals(["annotation", "name-heuristic", "danger-floor"]),
});

const McpServerBlastRadius = Schema.Struct({
  serverId: Schema.String,
  severity: Schema.Literals(["critical", "high", "medium", "low"]),
  toolCount: Schema.Int,
  networkWriteCount: Schema.Int,
  writeCount: Schema.Int,
  unclassifiedCount: Schema.Int,
  dangerByOmission: Schema.Boolean,
  tools: Schema.Array(McpToolBlastRadius),
});

export const ExternalMcpAdvisoryResult = Schema.Struct({
  /** Whether this thread's provider can report connected MCP servers at all. */
  supported: Schema.Boolean,
  serverCount: Schema.Int,
  servers: Schema.Array(McpServerBlastRadius),
  note: Schema.optional(Schema.String),
});
export type ExternalMcpAdvisoryResult = typeof ExternalMcpAdvisoryResult.Type;

export class ExternalMcpAdvisoryService extends Context.Service<
  ExternalMcpAdvisoryService,
  {
    readonly classify: (input: {
      readonly providerSessionId: string;
    }) => Effect.Effect<ExternalMcpAdvisoryResult, OrchestratorMcpFailure>;
  }
>()("t3/security/ExternalMcpAdvisoryService") {}

const make = Effect.gen(function* () {
  const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;

  const classify: ExternalMcpAdvisoryService["Service"]["classify"] = Effect.fn(
    "ExternalMcpAdvisoryService.classify",
  )(function* (input) {
    const runtimeOption = yield* manager.get(ProviderSessionId.make(input.providerSessionId)).pipe(
      Effect.mapError(
        () =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "Could not read this thread's provider session.",
          }),
      ),
    );
    if (Option.isNone(runtimeOption))
      return {
        supported: true,
        serverCount: 0,
        servers: [],
        note: "No live provider session for this thread; start a turn and retry.",
      } satisfies ExternalMcpAdvisoryResult;
    const runtime = runtimeOption.value;
    if (runtime.mcpServerStatus === undefined)
      return {
        supported: false,
        serverCount: 0,
        servers: [],
        note: `The ${runtime.driver} provider cannot report connected MCP servers.`,
      } satisfies ExternalMcpAdvisoryResult;
    const statuses = yield* runtime.mcpServerStatus.pipe(
      Effect.mapError(
        () =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "Failed to read this thread's connected MCP servers.",
          }),
      ),
    );
    const servers = classifyMcpServers(
      statuses.map((status) => ({ serverId: status.name, tools: status.tools })),
    );
    return {
      supported: true,
      serverCount: servers.length,
      servers,
      note: "Advisory: severities are name/annotation heuristics, not enforcement. t3code and the provider still gate every call.",
    } satisfies ExternalMcpAdvisoryResult;
  });

  return ExternalMcpAdvisoryService.of({ classify });
});

export const layer: Layer.Layer<
  ExternalMcpAdvisoryService,
  never,
  ProviderSessionManager.ProviderSessionManagerV2
> = Layer.effect(ExternalMcpAdvisoryService, make);
