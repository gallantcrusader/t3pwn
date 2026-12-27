import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { type LearningError } from "@t3tools/contracts/learning";
import * as Effect from "effect/Effect";
import * as LearningService from "../../../learning/LearningService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller } from "../../threadAccess.ts";
import { LearningToolkit } from "./tools.ts";

const failure = (error: LearningError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });
const current = Effect.gen(function* () {
  const { caller } = yield* readCaller();
  if (caller === undefined)
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Learning tools require a calling project thread.",
    });
  return {
    projectId: caller.projectId,
    threadId: caller.id,
    learning: yield* LearningService.LearningService,
  };
});
export const layer = McpToolAccess.toLayer(LearningToolkit, {
  t3_learning_search: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { projectId, learning } = yield* current;
      return yield* learning.search({ ...input, projectId }).pipe(Effect.mapError(failure));
    }),
  ),
  t3_learning_record: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { projectId, threadId, learning } = yield* current;
      return yield* learning
        .record({ ...input, projectId, threadId })
        .pipe(Effect.mapError(failure));
    }),
  ),
  t3_security_skills_list: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const { projectId, learning } = yield* current;
      return (yield* learning.skills(projectId).pipe(Effect.mapError(failure))).filter(
        (skill) => skill.enabled,
      );
    }),
  ),
  t3_security_skills_load: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { projectId, learning } = yield* current;
      return yield* learning
        .loadSkill({ ...input, projectId, enabledOnly: true })
        .pipe(Effect.mapError(failure));
    }),
  ),
});
