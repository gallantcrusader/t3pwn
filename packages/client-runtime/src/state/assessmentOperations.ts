import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createAssessmentOperationsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    templates: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:assessments:operations:templates",
      tag: WS_METHODS.assessmentsOperationsTemplatesList,
      staleTimeMs: 0,
      idleTtlMs: 60_000,
    }),
    promptVersions: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:assessments:operations:prompt-versions",
      tag: WS_METHODS.assessmentsOperationsPromptVersionsList,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    digests: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:assessments:operations:digests",
      tag: WS_METHODS.assessmentsOperationsDigestsList,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    templateCreate: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:operations:template-create",
      tag: WS_METHODS.assessmentsOperationsTemplatesCreate,
    }),
    templateUpdate: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:operations:template-update",
      tag: WS_METHODS.assessmentsOperationsTemplatesUpdate,
    }),
    templateDelete: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:operations:template-delete",
      tag: WS_METHODS.assessmentsOperationsTemplatesDelete,
    }),
    updateFallbacks: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:operations:fallbacks",
      tag: WS_METHODS.assessmentsOperationsFallbacksUpdate,
    }),
    createFromTemplate: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:operations:from-template",
      tag: WS_METHODS.assessmentsOperationsCreateFromTemplate,
    }),
    inherit: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:operations:inherit",
      tag: WS_METHODS.assessmentsOperationsInherit,
    }),
    updateTags: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:operations:tags",
      tag: WS_METHODS.assessmentsOperationsTagsUpdate,
    }),
    upsertPrompt: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:operations:prompt-upsert",
      tag: WS_METHODS.assessmentsOperationsPromptVersionsUpsert,
    }),
    previewPrompt: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:operations:prompt-preview",
      tag: WS_METHODS.assessmentsOperationsPromptVersionsPreview,
    }),
    archive: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:operations:archive",
      tag: WS_METHODS.assessmentsOperationsArchive,
    }),
    exportAssessment: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:operations:export",
      tag: WS_METHODS.assessmentsOperationsExport,
    }),
    refreshDigest: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:operations:digest-refresh",
      tag: WS_METHODS.assessmentsOperationsDigestsRefresh,
    }),
    scopeSync: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:assessments:operations:scope-sync",
      tag: WS_METHODS.assessmentsOperationsScopeSync,
    }),
  };
}
