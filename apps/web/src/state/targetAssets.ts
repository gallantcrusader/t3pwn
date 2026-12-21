import { createTargetAssetsEnvironmentAtoms } from "@t3tools/client-runtime/state/target-assets";
import { connectionAtomRuntime } from "../connection/runtime";

const atoms = createTargetAssetsEnvironmentAtoms(connectionAtomRuntime);

export const targetAssetsList = atoms.list;
export const targetAssetsCounts = atoms.counts;
export const targetAssetsCompanies = atoms.companies;
export const targetAssetsEnrich = atoms.enrich;
