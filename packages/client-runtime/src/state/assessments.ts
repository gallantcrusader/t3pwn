import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createAssessmentsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:assessments:list",
      tag: WS_METHODS.assessmentsList,
      staleTimeMs: 0,
      idleTtlMs: 60_000,
    }),
    detail: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:assessments:detail",
      tag: WS_METHODS.assessmentsGet,
      staleTimeMs: 0,
      idleTtlMs: 60_000,
    }),
    overview: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:assessments:overview",
      tag: WS_METHODS.assessmentsOverview,
      staleTimeMs: 0,
      idleTtlMs: 60_000,
    }),
    coverage: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:assessments:coverage",
      tag: WS_METHODS.assessmentsCoverage,
      staleTimeMs: 0,
      idleTtlMs: 60_000,
    }),
    targets: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:assessments:targets",
      tag: WS_METHODS.assessmentTargetsList,
      staleTimeMs: 0,
      idleTtlMs: 60_000,
    }),
    create: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:create",
      tag: WS_METHODS.assessmentsCreate,
    }),
    control: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:control",
      tag: WS_METHODS.assessmentsControl,
    }),
    trafficCapture: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:traffic-capture",
      tag: WS_METHODS.assessmentsTrafficCapture,
    }),
    targetsAdd: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:targets-add",
      tag: WS_METHODS.assessmentTargetsAdd,
    }),
    goalsAdd: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:goals-add",
      tag: WS_METHODS.assessmentGoalsAdd,
    }),
    intentsAdd: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:intents-add",
      tag: WS_METHODS.assessmentIntentsAdd,
    }),
    factsRecord: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:facts-record",
      tag: WS_METHODS.assessmentFactsRecord,
    }),
  };
}
