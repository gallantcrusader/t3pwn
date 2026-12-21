import { createPolicyEnvironmentAtoms } from "@t3tools/client-runtime/state/policy";
import { connectionAtomRuntime } from "../connection/runtime";

const atoms = createPolicyEnvironmentAtoms(connectionAtomRuntime);

export const policyRules = atoms.rules;
export const policyApprovals = atoms.approvals;
export const policyAudit = atoms.audit;
export const policyCreateRule = atoms.createRule;
export const policyUpdateRule = atoms.updateRule;
export const policyDeleteRule = atoms.deleteRule;
export const policyDecideApproval = atoms.decideApproval;
