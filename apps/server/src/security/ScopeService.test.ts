import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ScopeService from "./ScopeService.ts";

const project = ProjectId.make("scope-project");
const other = ProjectId.make("other-project");
const layer = ScopeService.layer.pipe(
  Layer.provideMerge(ServerSettings.layer),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-scope-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const desktop = "Desktop";
const web = "Firefox on macOS";
it.effect(
  "replaces one project's rules, rejects invalid updates, and removes without losing another project",
  () =>
    Effect.gen(function* () {
      const service = yield* ScopeService.ScopeService;
      const store = yield* ServerSettings.ServerSettingsService;
      expect(yield* service.get(project)).toBeNull();
      yield* service.update(
        {
          projectId: project,
          baseRevision: 0,
          scope: { allowedTargets: ["*.example.com", "example.com"], notes: "Authorized lab" },
        },
        desktop,
      );
      yield* service.update(
        {
          projectId: other,
          baseRevision: 0,
          scope: { allowedTargets: ["192.0.2.0/24"] },
        },
        desktop,
      );
      yield* service.update(
        { projectId: project, baseRevision: 1, scope: { allowedTargets: [] } },
        desktop,
      );
      expect(yield* service.check(project, "example.com")).toMatchObject({
        allowed: false,
        configured: true,
      });
      expect(yield* service.get(project)).toEqual({ allowedTargets: [] });
      expect(
        yield* service
          .update(
            {
              projectId: project,
              baseRevision: 2,
              scope: { allowedTargets: ["10.0.0.0/"] },
            },
            desktop,
          )
          .pipe(Effect.flip),
      ).toMatchObject({ operation: "validate" });
      expect(yield* service.get(project)).toEqual({ allowedTargets: [] });
      const removed = yield* service.update(
        { projectId: project, baseRevision: 2, scope: null },
        web,
      );
      expect(removed).toMatchObject({
        revision: 3,
        changedBy: web,
        before: { allowedTargets: [] },
        after: null,
      });
      expect((yield* store.getSettings).engagementScopeRevisions?.[project]).toEqual({
        revision: 3,
        changedBy: web,
        changedAt: removed.changedAt,
      });
      expect(yield* service.get(project)).toBeNull();
      expect(yield* service.check(other, "192.0.2.4")).toMatchObject({ allowed: true });
      expect((yield* store.getSettings).engagementScopes[other]).toEqual({
        allowedTargets: ["192.0.2.0/24"],
      });
    }).pipe(Effect.provide(layer)),
);

it.effect("resolves repository path symlinks and denies nonexistent targets", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const service = yield* ScopeService.ScopeService;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const repo = path.join(root, "repo");
      const outside = path.join(root, "outside");
      yield* fs.makeDirectory(repo);
      yield* fs.writeFileString(outside, "fixture");
      yield* fs.writeFileString(path.join(repo, "inside"), "fixture");
      yield* fs.symlink(outside, path.join(repo, "escape"));
      const alias = path.join(root, "alias");
      yield* fs.symlink(repo, alias);
      yield* service.update(
        {
          projectId: project,
          baseRevision: 0,
          scope: { allowedTargets: [alias] },
        },
        desktop,
      );
      expect(yield* service.check(project, path.join(repo, "inside"))).toMatchObject({
        allowed: true,
        matchedRule: alias,
      });
      expect(yield* service.check(project, outside)).toMatchObject({ allowed: false });
      yield* service.update(
        {
          projectId: project,
          baseRevision: 1,
          scope: { allowedTargets: [repo] },
        },
        desktop,
      );
      expect(yield* service.check(project, path.join(alias, "inside"))).toMatchObject({
        allowed: true,
      });
      expect(yield* service.check(project, path.join(repo, "escape"))).toMatchObject({
        allowed: false,
      });
      expect(yield* service.check(project, path.join(repo, "missing"))).toMatchObject({
        allowed: false,
      });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("rejects stale saves and restores even after a scope is removed", () =>
  Effect.gen(function* () {
    const service = yield* ScopeService.ScopeService;
    const input = {
      projectId: project,
      baseRevision: 0,
      scope: { allowedTargets: ["lab.example.com"] },
    };
    yield* service.update(input, desktop);
    yield* service.update({ ...input, baseRevision: 1, scope: null }, web);
    for (const result of [
      yield* service.update(input, desktop).pipe(Effect.flip),
      yield* service
        .restore({ projectId: project, baseRevision: 1, revision: 1 }, desktop)
        .pipe(Effect.flip),
    ]) {
      expect(result).toMatchObject({ _tag: "ScopeRevisionConflict", currentRevision: 2 });
    }
    expect(
      (yield* service.history({ projectId: project })).entries.map((entry) => entry.revision),
    ).toEqual([2, 1]);
    expect(yield* service.get(project)).toBeNull();
  }).pipe(Effect.provide(layer)),
);

it.effect("commits exactly one of two concurrent edits based on the same revision", () =>
  Effect.gen(function* () {
    const service = yield* ScopeService.ScopeService;
    const results = yield* Effect.forEach(
      [desktop, web],
      (author) =>
        service
          .update(
            {
              projectId: project,
              baseRevision: 0,
              scope: { allowedTargets: [], notes: author },
            },
            author,
          )
          .pipe(Effect.result),
      { concurrency: "unbounded" },
    );
    const committed = results.filter(Result.isSuccess).map((result) => result.success);
    expect(committed).toHaveLength(1);
    expect(results.filter(Result.isFailure).map((result) => result.failure)).toMatchObject([
      { _tag: "ScopeRevisionConflict", baseRevision: 0, currentRevision: 1 },
    ]);
    expect((yield* service.history({ projectId: project })).entries).toEqual(committed);
    expect(yield* service.get(project)).toEqual(committed[0]?.after);
  }).pipe(Effect.provide(layer)),
);

it.effect("restores targets and notes by appending a new revision", () =>
  Effect.gen(function* () {
    const service = yield* ScopeService.ScopeService;
    const original = { allowedTargets: ["lab.example.com"], notes: "Lab window" };
    const first = yield* service.update(
      { projectId: project, baseRevision: 0, scope: original },
      desktop,
    );
    const removal = yield* service.update(
      { projectId: project, baseRevision: 1, scope: null },
      desktop,
    );
    const restored = yield* service.restore(
      { projectId: project, baseRevision: 2, revision: 1 },
      web,
    );
    expect(restored).toMatchObject({ revision: 3, changedBy: web, before: null, after: original });
    expect((yield* service.history({ projectId: project })).entries).toEqual([
      restored,
      removal,
      first,
    ]);
    expect(yield* service.get(project)).toEqual(original);
    const restoredRemoval = yield* service.restore(
      { projectId: project, baseRevision: 3, revision: 2 },
      web,
    );
    expect(restoredRemoval).toMatchObject({ revision: 4, before: original, after: null });
  }).pipe(Effect.provide(layer)),
);

it.effect("pages newest first with an exclusive revision cursor that survives new edits", () =>
  Effect.gen(function* () {
    const service = yield* ScopeService.ScopeService;
    for (let baseRevision = 0; baseRevision < 7; baseRevision++) {
      yield* service.update(
        {
          projectId: project,
          baseRevision,
          scope: { allowedTargets: [], notes: String(baseRevision) },
        },
        desktop,
      );
    }
    const first = yield* service.history({ projectId: project });
    expect(first.entries.map((entry) => entry.revision)).toEqual([7, 6, 5, 4, 3]);
    expect(first.nextBeforeRevision).toBe(3);

    yield* service.update({ projectId: project, baseRevision: 7, scope: null }, web);
    const second = yield* service.history({ projectId: project, beforeRevision: 3 });
    expect(second.entries.map((entry) => entry.revision)).toEqual([2, 1]);
    expect(second.nextBeforeRevision).toBeNull();
    expect(yield* service.history({ projectId: project, beforeRevision: 1 })).toEqual({
      entries: [],
      nextBeforeRevision: null,
    });
    expect((yield* service.history({ projectId: other })).entries).toEqual([]);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps the newest revisions once history reaches its limit", () =>
  Effect.gen(function* () {
    const service = yield* ScopeService.ScopeService;
    const edits = ServerSettings.SCOPE_AUDIT_LIMIT + 2;
    for (let baseRevision = 0; baseRevision < edits; baseRevision++) {
      yield* service.update(
        {
          projectId: project,
          baseRevision,
          scope: { allowedTargets: [], notes: String(baseRevision) },
        },
        desktop,
      );
    }
    const revisions: Array<number> = [];
    let beforeRevision: number | undefined;
    do {
      const page = yield* service.history({
        projectId: project,
        ...(beforeRevision === undefined ? {} : { beforeRevision }),
      });
      revisions.push(...page.entries.map((entry) => entry.revision));
      beforeRevision = page.nextBeforeRevision ?? undefined;
    } while (beforeRevision !== undefined);
    expect(revisions).toHaveLength(ServerSettings.SCOPE_AUDIT_LIMIT);
    expect(revisions[0]).toBe(edits);
    expect(revisions.at(-1)).toBe(edits - ServerSettings.SCOPE_AUDIT_LIMIT + 1);
  }).pipe(Effect.provide(layer)),
);

it.effect("imports a legacy settings scope once as revision 1 with an unknown author", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const service = yield* ScopeService.ScopeService;
    const settings = yield* ServerSettings.ServerSettingsService;
    const original = { allowedTargets: ["lab.example.com"], notes: "Legacy notes" };
    yield* fs.writeFileString(
      config.settingsPath,
      JSON.stringify({
        engagementScopes: { [project]: original },
      }),
    );
    expect(yield* service.get(project)).toEqual(original);
    const imported = (yield* service.history({ projectId: project })).entries;
    expect(imported).toMatchObject([
      { revision: 1, changedBy: null, before: null, after: original },
    ]);
    const written = JSON.parse(yield* fs.readFileString(config.settingsPath));
    expect(written.scopeAudit[project]).toEqual(imported);

    const result = yield* settings.updateSettings({ responseStreamingMode: "turn" });
    expect(result.engagementScopeRevisions?.[project]).toMatchObject({
      revision: 1,
      changedBy: null,
    });
    expect(result).not.toHaveProperty("scopeAudit");
    expect((yield* service.history({ projectId: project })).entries).toEqual(imported);
    expect(JSON.parse(yield* fs.readFileString(config.settingsPath)).scopeAudit[project]).toEqual(
      imported,
    );
  }).pipe(Effect.provide(layer)),
);
