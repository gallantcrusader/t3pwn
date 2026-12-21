import { createAssessmentsEnvironmentAtoms } from "@t3tools/client-runtime/state/assessments";
import { connectionAtomRuntime } from "../connection/runtime";

const atoms = createAssessmentsEnvironmentAtoms(connectionAtomRuntime);

export const assessmentsList = atoms.list;
export const assessmentsOverview = atoms.overview;
export const assessmentsCoverage = atoms.coverage;
export const assessmentsCreate = atoms.create;
export const assessmentControl = atoms.control;
export const assessmentsTrafficCapture = atoms.trafficCapture;
export const assessmentsGraph = atoms.graph;
export const assessmentsActivity = atoms.activity;
export const assessmentTodos = atoms.todos;
export const assessmentHintsAdd = atoms.hintsAdd;
export const assessmentIntentsControl = atoms.intentsControl;
export const assessmentPlanNextRound = atoms.planNextRound;
export const assessmentDispatchIntent = atoms.dispatchIntent;
export const assessmentEngineStatus = atoms.engineStatus;
export const assessmentUsage = atoms.usage;
export const assessmentEngineStart = atoms.engineStart;
export const assessmentDelete = atoms.delete;
export const assessmentTriggers = atoms.triggers;
export const assessmentTriggerUpsert = atoms.triggerUpsert;
export const assessmentTriggerDelete = atoms.triggerDelete;
export const assessmentTriggerRunDue = atoms.triggerRunDue;
export const assessmentTargets = atoms.targets;
export const assessmentTargetsAdd = atoms.targetsAdd;
