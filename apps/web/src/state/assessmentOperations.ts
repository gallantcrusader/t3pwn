import { createAssessmentOperationsEnvironmentAtoms } from "@t3tools/client-runtime/state/assessmentOperations";
import { connectionAtomRuntime } from "../connection/runtime";

export const assessmentOperationsEnvironment =
  createAssessmentOperationsEnvironmentAtoms(connectionAtomRuntime);
