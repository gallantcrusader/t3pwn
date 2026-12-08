import { createEngagementScopeEnvironmentAtoms } from "@t3tools/client-runtime/state/engagementScope";
import { connectionAtomRuntime } from "../connection/runtime";

export const engagementScopeEnvironment =
  createEngagementScopeEnvironmentAtoms(connectionAtomRuntime);
