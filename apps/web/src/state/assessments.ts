import { createAssessmentsEnvironmentAtoms } from "@t3tools/client-runtime/state/assessments";
import { connectionAtomRuntime } from "../connection/runtime";

const atoms = createAssessmentsEnvironmentAtoms(connectionAtomRuntime);

export const assessmentsList = atoms.list;
export const assessmentsOverview = atoms.overview;
export const assessmentsCoverage = atoms.coverage;
export const assessmentsCreate = atoms.create;
export const assessmentsTrafficCapture = atoms.trafficCapture;
export const assessmentTargets = atoms.targets;
export const assessmentTargetsAdd = atoms.targetsAdd;
