import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { createSwarmQueries } from "@t3tools/client-runtime/state/swarms";
import { WS_METHODS } from "@t3tools/contracts";
import { connectionAtomRuntime } from "../connection/runtime";

const queries = createSwarmQueries(connectionAtomRuntime);
export const swarmsList = queries.list;
export const swarmForum = queries.forum;
export const swarmsStart = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:swarms:start",
  tag: WS_METHODS.swarmsStart,
});
export const swarmsStop = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:swarms:stop",
  tag: WS_METHODS.swarmsStop,
});
export const swarmsResume = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:swarms:resume",
  tag: WS_METHODS.swarmsResume,
});
