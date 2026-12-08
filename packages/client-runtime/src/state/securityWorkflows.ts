import { WS_METHODS } from "@t3tools/contracts";
import { type Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createSecurityWorkflowEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    templates: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "security-workflows:templates",
      tag: WS_METHODS.securityWorkflowsList,
      staleTimeMs: 60_000,
    }),
    start: createEnvironmentRpcCommand(runtime, {
      label: "security-workflows:start",
      tag: WS_METHODS.securityWorkflowsStart,
    }),
  };
}
