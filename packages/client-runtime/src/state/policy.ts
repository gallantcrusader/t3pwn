import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createPolicyEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    rules: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:policy:rules",
      tag: WS_METHODS.policyRulesList,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    approvals: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:policy:approvals",
      tag: WS_METHODS.policyApprovalsList,
      staleTimeMs: 0,
      idleTtlMs: 15_000,
    }),
    audit: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:policy:audit",
      tag: WS_METHODS.policyAuditList,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    createRule: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:policy:create-rule",
      tag: WS_METHODS.policyRulesCreate,
    }),
    updateRule: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:policy:update-rule",
      tag: WS_METHODS.policyRulesUpdate,
    }),
    deleteRule: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:policy:delete-rule",
      tag: WS_METHODS.policyRulesDelete,
    }),
    decideApproval: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:policy:decide-approval",
      tag: WS_METHODS.policyApprovalsDecide,
    }),
  };
}
