import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createTrafficEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:traffic:list",
      tag: WS_METHODS.trafficList,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    detail: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:traffic:detail",
      tag: WS_METHODS.trafficGet,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    body: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:traffic:body",
      tag: WS_METHODS.trafficBody,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    hosts: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:traffic:hosts",
      tag: WS_METHODS.trafficHosts,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    stats: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:traffic:stats",
      tag: WS_METHODS.trafficStats,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    proxyStatus: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:traffic:proxy-status",
      tag: WS_METHODS.trafficProxyStatus,
      staleTimeMs: 0,
      idleTtlMs: 5_000,
    }),
    deleteHost: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:traffic:delete-host",
      tag: WS_METHODS.trafficDeleteHost,
    }),
    deleteAll: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:traffic:delete-all",
      tag: WS_METHODS.trafficDeleteAll,
    }),
    compact: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:traffic:compact",
      tag: WS_METHODS.trafficCompact,
    }),
    snapshot: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:traffic:snapshot",
      tag: WS_METHODS.trafficSnapshot,
    }),
    findingsList: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:findings:traffic",
      tag: WS_METHODS.findingsTrafficList,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    findingsBind: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:findings:traffic-bind",
      tag: WS_METHODS.findingsTrafficBind,
    }),
    findingsRemove: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:findings:traffic-remove",
      tag: WS_METHODS.findingsTrafficRemove,
    }),
    findingsBody: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:findings:traffic-body",
      tag: WS_METHODS.findingsTrafficBody,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
  };
}
