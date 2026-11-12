import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ServerSettings from "../serverSettings.ts";
import * as ScopeService from "./ScopeService.ts";

const project = ProjectId.make("scope-project");
const other = ProjectId.make("other-project");
const settings = ServerSettings.ServerSettingsService.layerTest();
const layer = ScopeService.layer.pipe(
  Layer.provideMerge(settings),
  Layer.provideMerge(NodeServices.layer),
);
it.effect(
  "replaces one project's rules, rejects invalid updates, and removes without losing another project",
  () =>
    Effect.gen(function* () {
      const service = yield* ScopeService.ScopeService;
      const store = yield* ServerSettings.ServerSettingsService;
      expect(yield* service.get(project)).toBeNull();
      yield* service.update(project, {
        allowedTargets: ["*.example.com", "example.com"],
        notes: "Authorized lab",
      });
      yield* service.update(other, { allowedTargets: ["192.0.2.0/24"] });
      yield* service.update(project, { allowedTargets: [] });
      expect(yield* service.check(project, "example.com")).toMatchObject({
        allowed: false,
        configured: true,
      });
      expect(yield* service.get(project)).toEqual({ allowedTargets: [] });
      expect(
        (yield* service.update(project, { allowedTargets: ["10.0.0.0/"] }).pipe(Effect.flip))
          .operation,
      ).toBe("validate");
      expect(yield* service.get(project)).toEqual({ allowedTargets: [] });
      yield* service.update(project, null);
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
      yield* service.update(project, { allowedTargets: [alias] });
      expect(yield* service.check(project, path.join(repo, "inside"))).toMatchObject({
        allowed: true,
        matchedRule: alias,
      });
      expect(yield* service.check(project, outside)).toMatchObject({ allowed: false });
      yield* service.update(project, { allowedTargets: [repo] });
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
