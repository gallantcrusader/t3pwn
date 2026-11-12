import { createSecurityWorkflowEnvironmentAtoms } from "@t3tools/client-runtime/state/securityWorkflows";
import { connectionAtomRuntime } from "../connection/runtime";

export const securityWorkflowsEnvironment =
  createSecurityWorkflowEnvironmentAtoms(connectionAtomRuntime);
