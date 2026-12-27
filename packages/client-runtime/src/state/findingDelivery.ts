import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createFindingDeliveryEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    reports: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:findings:reports",
      tag: WS_METHODS.findingReportList,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    report: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:findings:report",
      tag: WS_METHODS.findingReportGet,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    retests: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:findings:retests",
      tag: WS_METHODS.findingRetestList,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    generateReport: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:findings:generate-report",
      tag: WS_METHODS.findingReportGenerate,
    }),
    reportPackage: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:findings:report-package",
      tag: WS_METHODS.findingReportPackage,
    }),
    startRetest: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:findings:start-retest",
      tag: WS_METHODS.findingRetestStart,
    }),
    recordVerdict: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:findings:retest-verdict",
      tag: WS_METHODS.findingRetestVerdict,
    }),
    cancelRetest: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:findings:cancel-retest",
      tag: WS_METHODS.findingRetestCancel,
    }),
    deepen: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:findings:deepen",
      tag: WS_METHODS.findingDeepen,
    }),
  };
}
