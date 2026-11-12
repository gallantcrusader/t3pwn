import {
  EngagementScopeError,
  type EngagementScope,
  type ProjectId,
  type ScopeCheckResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ServerSettings from "../serverSettings.ts";
import { checkScope, isLocalPath, parseScopeRule } from "./scopeMatching.ts";

export class ScopeService extends Context.Service<
  ScopeService,
  {
    readonly get: (
      projectId: ProjectId,
    ) => Effect.Effect<EngagementScope | null, EngagementScopeError>;
    readonly update: (
      projectId: ProjectId,
      scope: EngagementScope | null,
    ) => Effect.Effect<EngagementScope | null, EngagementScopeError>;
    readonly check: (
      projectId: ProjectId,
      target: string,
    ) => Effect.Effect<ScopeCheckResult, EngagementScopeError>;
  }
>()("t3/security/ScopeService") {}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;
  const get = Effect.fn("ScopeService.get")(function* (projectId: ProjectId) {
    const current = yield* settings.getSettings.pipe(
      Effect.mapError((cause) => new EngagementScopeError({ operation: "read", cause })),
    );
    return current.engagementScopes[projectId] ?? null;
  });
  const update = Effect.fn("ScopeService.update")(function* (
    projectId: ProjectId,
    scope: EngagementScope | null,
  ) {
    yield* Effect.try({
      try: () => scope?.allowedTargets.forEach(parseScopeRule),
      catch: (cause) => new EngagementScopeError({ operation: "validate", cause }),
    });
    yield* settings
      .updateSettings({ engagementScopes: { [projectId]: scope } })
      .pipe(Effect.mapError((cause) => new EngagementScopeError({ operation: "update", cause })));
    return scope;
  });
  const check = Effect.fn("ScopeService.check")(function* (projectId: ProjectId, target: string) {
    const scope = yield* get(projectId);
    if (scope === null || !isLocalPath(target)) return checkScope(scope, target);
    // Paths are compared after resolving symlinks; a missing path cannot establish confinement.
    const realTarget = yield* fs.realPath(target).pipe(Effect.option);
    if (Option.isNone(realTarget))
      return {
        allowed: false,
        configured: true,
        reason: "Cannot resolve the target path on this environment.",
      };
    for (const rule of scope.allowedTargets.filter(isLocalPath)) {
      const realRule = yield* fs.realPath(rule).pipe(Effect.option);
      if (Option.isNone(realRule)) continue;
      const verdict = checkScope({ allowedTargets: [realRule.value] }, realTarget.value);
      if (verdict.allowed) return { ...verdict, matchedRule: rule };
    }
    return checkScope({ allowedTargets: [] }, realTarget.value);
  });
  return ScopeService.of({ get, update, check });
});
export const layer = Layer.effect(ScopeService, make);
