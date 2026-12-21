import { createPolicyEnvironmentAtoms } from "@t3tools/client-runtime/state/policy";
import { connectionAtomRuntime } from "../connection/runtime";

const atoms = createPolicyEnvironmentAtoms(connectionAtomRuntime);

export const policyApprovals = atoms.approvals;
export const policyDecideApproval = atoms.decideApproval;
