import { createAssessmentOperationsEnvironmentAtoms } from "@t3tools/client-runtime/state/assessmentOperations";
import { createAssessmentsEnvironmentAtoms } from "@t3tools/client-runtime/state/assessments";
import { connectionAtomRuntime } from "../connection/runtime";

export const assessmentsEnvironment = createAssessmentsEnvironmentAtoms(connectionAtomRuntime);
export const assessmentOperationsEnvironment =
  createAssessmentOperationsEnvironmentAtoms(connectionAtomRuntime);
