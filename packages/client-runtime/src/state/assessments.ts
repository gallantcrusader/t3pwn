import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";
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
    graph: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:assessments:graph",
      tag: WS_METHODS.assessmentsGraph,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    activity: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:assessments:activity",
      tag: WS_METHODS.assessmentsActivity,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    todos: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:assessments:todos",
      tag: WS_METHODS.assessmentsTodosGet,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    constraints: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:assessments:constraints",
      tag: WS_METHODS.assessmentsConstraintsList,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    engineStatus: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:assessments:engine-status",
      tag: WS_METHODS.assessmentsEngineStatus,
      staleTimeMs: 0,
      idleTtlMs: 15_000,
    }),
    usage: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:assessments:usage",
      tag: WS_METHODS.assessmentsUsageGet,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    triggers: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:assessments:triggers",
      tag: WS_METHODS.assessmentsTriggersList,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    triggerUpsert: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:trigger-upsert",
      tag: WS_METHODS.assessmentsTriggersUpsert,
    }),
    triggerDelete: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:trigger-delete",
      tag: WS_METHODS.assessmentsTriggersDelete,
    }),
    triggerRunDue: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:triggers-run-due",
      tag: WS_METHODS.assessmentsTriggersRunDue,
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
    hintsAdd: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:hints-add",
      tag: WS_METHODS.assessmentsHintsAdd,
    }),
    intentsControl: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:intents-control",
      tag: WS_METHODS.assessmentsIntentsControl,
    }),
    todosUpdate: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:todos-update",
      tag: WS_METHODS.assessmentsTodosUpdate,
    }),
    planNextRound: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:plan-next-round",
      tag: WS_METHODS.assessmentsPlanNextRound,
    }),
    dispatchIntent: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:dispatch-intent",
      tag: WS_METHODS.assessmentsDispatchIntent,
    }),
    engineStart: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:engine-start",
      tag: WS_METHODS.assessmentsEngineStart,
    }),
    delete: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:delete",
      tag: WS_METHODS.assessmentsDelete,
    }),
  };
}
