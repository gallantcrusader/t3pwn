import { createFindingDeliveryEnvironmentAtoms } from "@t3tools/client-runtime/state/findingDelivery";
import { connectionAtomRuntime } from "../connection/runtime";

const atoms = createFindingDeliveryEnvironmentAtoms(connectionAtomRuntime);

export const findingRetests = atoms.retests;
export const findingReportGenerate = atoms.generateReport;
export const findingReportPackage = atoms.reportPackage;
export const findingRetestStart = atoms.startRetest;
