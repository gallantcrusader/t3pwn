import { createTrafficEnvironmentAtoms } from "@t3tools/client-runtime/state/traffic";
import { connectionAtomRuntime } from "../connection/runtime";

const atoms = createTrafficEnvironmentAtoms(connectionAtomRuntime);

export const trafficList = atoms.list;
export const trafficDetail = atoms.detail;
export const trafficBody = atoms.body;
export const trafficHosts = atoms.hosts;
export const trafficStats = atoms.stats;
export const trafficProxyStatus = atoms.proxyStatus;
export const trafficDeleteHost = atoms.deleteHost;
export const trafficDeleteAll = atoms.deleteAll;
export const trafficCompact = atoms.compact;
export const findingTrafficBind = atoms.findingsBind;
export const findingTrafficRemove = atoms.findingsRemove;
