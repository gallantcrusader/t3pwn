import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import * as ScopeService from "../security/ScopeService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AssessmentEngine from "./AssessmentEngine.ts";
import * as AssessmentGraph from "./AssessmentGraphService.ts";
import * as AssessmentOperations from "./AssessmentOperationsService.ts";
import * as AssessmentPlanning from "./AssessmentPlanningService.ts";
import * as Assessments from "./AssessmentService.ts";

export const layer = Layer.merge(
  AssessmentEngine.layer.pipe(Layer.provide(AssessmentPlanning.layer)),
  AssessmentOperations.layer,
).pipe(
  Layer.provide(AssessmentGraph.layer),
  Layer.provideMerge(Assessments.layer),
  Layer.provideMerge(
    ScopeService.layer.pipe(
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(NodeServices.layer),
    ),
  ),
);
