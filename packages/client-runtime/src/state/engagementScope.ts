import { WS_METHODS } from "@t3tools/contracts/rpc";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type ServerSettings } from "@t3tools/contracts/settings";
import * as Atom from "effect/reactivity/Atom";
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
  const scopes = settings?.engagementScopes;
  return projectId !== null && scopes !== undefined && Object.hasOwn(scopes, projectId)
    ? (scopes[projectId] ?? null)
    : null;
}

export function projectScopeRevision(
  settings: ServerSettings | null | undefined,
  projectId: ProjectId,
) {
  const revisions = settings?.engagementScopeRevisions;
  return revisions !== undefined && Object.hasOwn(revisions, projectId)
    ? (revisions[projectId] ?? null)
    : null;
}

export function createEngagementScopeEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    update: createEnvironmentRpcCommand(runtime, {
      label: "engagement-scope:update",
      tag: WS_METHODS.scopeUpdate,
    }),
    restore: createEnvironmentRpcCommand(runtime, {
      label: "engagement-scope:restore",
      tag: WS_METHODS.scopeRestore,
    }),
    history: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "engagement-scope:history",
      tag: WS_METHODS.scopeHistory,
    }),
    binaryCapabilities: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "binary-analysis:capabilities",
      tag: WS_METHODS.binaryAnalysisCapabilities,
      staleTimeMs: 60_000,
      idleTtlMs: 60_000,
    }),
  };
}
