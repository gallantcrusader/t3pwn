import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Atom from "effect/reactivity/Atom";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createLearningEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    search: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "learning:search",
      tag: WS_METHODS.learningSearch,
      staleTimeMs: 5000,
    }),
    skills: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "security-skills:list",
      tag: WS_METHODS.securitySkillsList,
      staleTimeMs: 5000,
    }),
    loadSkill: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "security-skills:load",
      tag: WS_METHODS.securitySkillsLoad,
    }),
    suggestions: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "learning:suggestions",
      tag: WS_METHODS.learningSuggestionsList,
      staleTimeMs: 5000,
    }),
    settings: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "learning:settings",
      tag: WS_METHODS.learningSettingsGet,
      staleTimeMs: 5000,
    }),
    approveSuggestion: createEnvironmentRpcCommand(runtime, {
      label: "learning:suggestions:approve",
      tag: WS_METHODS.learningSuggestionsApprove,
    }),
    discardSuggestion: createEnvironmentRpcCommand(runtime, {
      label: "learning:suggestions:discard",
      tag: WS_METHODS.learningSuggestionsDiscard,
    }),
    restoreSuggestion: createEnvironmentRpcCommand(runtime, {
      label: "learning:suggestions:restore",
      tag: WS_METHODS.learningSuggestionsRestore,
    }),
    setSettings: createEnvironmentRpcCommand(runtime, {
      label: "learning:settings:set",
      tag: WS_METHODS.learningSettingsSet,
    }),
    edit: createEnvironmentRpcCommand(runtime, {
      label: "learning:edit",
      tag: WS_METHODS.learningEdit,
    }),
    delete: createEnvironmentRpcCommand(runtime, {
      label: "learning:delete",
      tag: WS_METHODS.learningDelete,
    }),
    setSkill: createEnvironmentRpcCommand(runtime, {
      label: "security-skills:set",
      tag: WS_METHODS.securitySkillsSet,
    }),
  };
}
