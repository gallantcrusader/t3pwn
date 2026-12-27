import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createFindingsQueries<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return {
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:findings:list",
      tag: WS_METHODS.findingsList,
      staleTimeMs: 0,
      idleTtlMs: 60_000,
    }),
    detail: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:findings:detail",
      tag: WS_METHODS.findingsGet,
      staleTimeMs: 0,
      idleTtlMs: 60_000,
    }),
  };
}
