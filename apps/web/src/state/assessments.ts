import { createAssessmentsEnvironmentAtoms } from "@t3tools/client-runtime/state/assessments";
import { connectionAtomRuntime } from "../connection/runtime";

const atoms = createAssessmentsEnvironmentAtoms(connectionAtomRuntime);

export const assessmentsList = atoms.list;
export const assessmentsOverview = atoms.overview;
export const assessmentsCreate = atoms.create;
