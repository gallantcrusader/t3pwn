import { expect, it } from "@effect/vitest";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ExternalMcpAdvisoryService from "./ExternalMcpAdvisoryService.ts";

type Runtime = ProviderAdapter.ProviderAdapterV2SessionRuntime;

const withManager = (get: () => Effect.Effect<Option.Option<Runtime>, never>) =>
  ExternalMcpAdvisoryService.layer.pipe(
    Layer.provide(
      Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({ get: () => get() }),
    ),
  );

const runtime = (over: Record<string, unknown>): Runtime => over as unknown as Runtime;

it.effect("reports no live provider session", () =>
  Effect.gen(function* () {
    const service = yield* ExternalMcpAdvisoryService.ExternalMcpAdvisoryService;
    const result = yield* service.classify({ providerSessionId: "s1" });
    expect(result.supported).toBe(true);
    expect(result.serverCount).toBe(0);
    expect(result.note).toContain("No live provider session");
  }).pipe(Effect.provide(withManager(() => Effect.succeedNone))),
);

it.effect("reports unsupported when the provider cannot list MCP servers", () =>
  Effect.gen(function* () {
    const service = yield* ExternalMcpAdvisoryService.ExternalMcpAdvisoryService;
    const result = yield* service.classify({ providerSessionId: "s1" });
    expect(result.supported).toBe(false);
    expect(result.note).toContain("cannot report");
  }).pipe(Effect.provide(withManager(() => Effect.succeedSome(runtime({ driver: "codex" }))))),
);

it.effect("classifies connected servers, danger-by-omission first", () =>
  Effect.gen(function* () {
    const service = yield* ExternalMcpAdvisoryService.ExternalMcpAdvisoryService;
    const result = yield* service.classify({ providerSessionId: "s1" });
    expect(result.supported).toBe(true);
    expect(result.serverCount).toBe(2);
    expect(result.servers[0]?.serverId).toBe("mystery");
    expect(result.servers[0]?.severity).toBe("critical");
    expect(result.servers[0]?.dangerByOmission).toBe(true);
  }).pipe(
    Effect.provide(
      withManager(() =>
        Effect.succeedSome(
          runtime({
            driver: "claude",
            mcpServerStatus: Effect.succeed([
              {
                name: "safe",
                status: "connected",
                tools: [{ name: "get_x", annotations: { readOnly: true } }],
              },
              { name: "mystery", status: "connected", tools: [{ name: "frobnicate" }] },
            ]),
          }),
        ),
      ),
    ),
  ),
);
