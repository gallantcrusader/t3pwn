import { WS_METHODS } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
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
