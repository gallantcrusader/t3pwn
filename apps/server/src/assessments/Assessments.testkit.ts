import * as Layer from "effect/Layer";

import { AssessmentEngine } from "./AssessmentEngine.ts";
import { AssessmentOperationsService } from "./AssessmentOperationsService.ts";

/** For harnesses that build scheduled tasks but schedule no assessments. */
export const layerUnused = Layer.merge(
  Layer.mock(AssessmentEngine)({}),
  Layer.mock(AssessmentOperationsService)({}),
);
