import {
  EngagementScopeError,
  ScopeRevisionConflict,
  ScopeRevisionNotFound,
  type EngagementScope,
  type ScopeAuditEntry,
  type ScopeCheckResult,
  type ScopeHistoryInput,
  type ScopeHistoryPage,
  type ScopeRestoreInput,
  type ScopeUpdateInput,
} from "@t3tools/contracts/engagementScope";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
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
      input: ScopeUpdateInput,
      changedBy: string,
    ) => Effect.Effect<ScopeAuditEntry, EngagementScopeError | ScopeRevisionConflict>;
    readonly restore: (
      input: ScopeRestoreInput,
      changedBy: string,
    ) => Effect.Effect<
      ScopeAuditEntry,
      EngagementScopeError | ScopeRevisionConflict | ScopeRevisionNotFound
    >;
    readonly history: (
      input: ScopeHistoryInput,
    ) => Effect.Effect<ScopeHistoryPage, EngagementScopeError>;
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
    return Object.hasOwn(current.engagementScopes, projectId)
      ? (current.engagementScopes[projectId] ?? null)
      : null;
  });
  const change = <E extends EngagementScopeError | ScopeRevisionNotFound>(
    input: { readonly projectId: ProjectId; readonly baseRevision: number },
    changedBy: string,
    choose: (entries: ReadonlyArray<ScopeAuditEntry>) => Effect.Effect<EngagementScope | null, E>,
  ) =>
    settings
      .updateEngagementScope(
        { projectId: input.projectId, changedBy },
        Effect.fnUntraced(function* (entries) {
          const currentRevision = entries[0]?.revision ?? 0;
          if (input.baseRevision !== currentRevision) {
            return yield* new ScopeRevisionConflict({
              baseRevision: input.baseRevision,
              currentRevision,
            });
          }
          return yield* choose(entries);
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          cause._tag === "ServerSettingsError"
            ? new EngagementScopeError({ operation: "update", cause })
            : cause,
        ),
      );
  const update = Effect.fn("ScopeService.update")((input: ScopeUpdateInput, changedBy: string) =>
    change(input, changedBy, () =>
      Effect.try({
        try: () => {
          input.scope?.allowedTargets.forEach(parseScopeRule);
          return input.scope;
        },
        catch: (cause) => new EngagementScopeError({ operation: "validate", cause }),
      }),
    ),
  );
  const restore = Effect.fn("ScopeService.restore")((input: ScopeRestoreInput, changedBy: string) =>
    change(input, changedBy, (entries) => {
      const entry = entries.find((entry) => entry.revision === input.revision);
      return entry === undefined
        ? Effect.fail(new ScopeRevisionNotFound({ revision: input.revision }))
        : Effect.succeed(entry.after);
    }),
  );
  const history = Effect.fn("ScopeService.history")(function* (input: ScopeHistoryInput) {
    const entries = yield* settings
      .getScopeAudit(input.projectId)
      .pipe(Effect.mapError((cause) => new EngagementScopeError({ operation: "read", cause })));
    const beforeRevision = input.beforeRevision;
    const start =
      beforeRevision === undefined
        ? 0
        : entries.findIndex((entry) => entry.revision < beforeRevision);
    const pageSize = 5;
    const page = start < 0 ? [] : entries.slice(start, start + pageSize);
    return {
      entries: page,
      nextBeforeRevision:
        start + pageSize < entries.length ? (page.at(-1)?.revision ?? null) : null,
    };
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
  return ScopeService.of({ get, update, restore, history, check });
});
export const layer = Layer.effect(ScopeService, make);
