import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createTargetAssetsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:target-assets:list",
      tag: WS_METHODS.assetsList,
      staleTimeMs: 0,
      idleTtlMs: 60_000,
    }),
    counts: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:target-assets:counts",
      tag: WS_METHODS.assetsCounts,
      staleTimeMs: 0,
      idleTtlMs: 60_000,
    }),
    companies: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:target-assets:companies",
      tag: WS_METHODS.assetsCompanies,
      staleTimeMs: 60_000,
      idleTtlMs: 60_000,
    }),
    upsert: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:target-assets:upsert",
      tag: WS_METHODS.assetsUpsert,
    }),
    enrich: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:target-assets:enrich",
      tag: WS_METHODS.assetsEnrich,
    }),
  };
}
