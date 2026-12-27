import { createFindingsQueries } from "@t3tools/client-runtime/state/findings";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { connectionAtomRuntime } from "../connection/runtime";

const queries = createFindingsQueries(connectionAtomRuntime);
export const findingsList = queries.list;
export const findingsDetail = queries.detail;
export const findingsUpdateStatus = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:findings:update-status",
  tag: WS_METHODS.findingsUpdateStatus,
});
export const findingsDelete = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:findings:delete",
  tag: WS_METHODS.findingsDelete,
});
export const findingsMerge = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:findings:merge",
  tag: WS_METHODS.findingsMerge,
});
export const findingsUnmerge = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:findings:unmerge",
  tag: WS_METHODS.findingsUnmerge,
});
export const findingsStartWorkflow = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:findings:start-workflow",
  tag: WS_METHODS.findingsStartWorkflow,
});
