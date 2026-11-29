import { WS_METHODS, type ProjectId, type ServerSettings } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export const ENGAGEMENT_SCOPE_ENFORCEMENT_NOTE = msg(
  "Claude is refused out-of-scope URLs and addresses in network tools. Other providers are told the scope but not blocked.",
);

export function projectEngagementScope(
  settings: ServerSettings | null | undefined,
  projectId: ProjectId | null,
) {
  return projectId === null ? null : (settings?.engagementScopes[projectId] ?? null);
}

export function createEngagementScopeEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    update: createEnvironmentRpcCommand(runtime, {
      label: "engagement-scope:update",
      tag: WS_METHODS.scopeUpdate,
    }),
    binaryCapabilities: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "binary-analysis:capabilities",
      tag: WS_METHODS.binaryAnalysisCapabilities,
      staleTimeMs: 60_000,
      idleTtlMs: 60_000,
    }),
  };
}
