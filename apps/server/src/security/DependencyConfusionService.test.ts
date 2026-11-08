import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as DependencyConfusionService from "./DependencyConfusionService.ts";

const fakeRegistry = (publicNames: ReadonlyArray<string>) => {
  const known = new Set(publicNames);
  return HttpClient.make((request) => {
    const segment = request.url.split("/").pop() ?? "";
    const name = decodeURIComponent(segment.replace(/%2f/gi, "/"));
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(null, { status: known.has(name) ? 200 : 404 }),
      ),
    );
  });
};

const testLayer = (publicNames: ReadonlyArray<string>) =>
  DependencyConfusionService.layer.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeRegistry(publicNames))),
    Layer.provideMerge(NodeServices.layer),
  );

const writeManifest = Effect.fn("test.writeManifest")(function* (manifest: unknown) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-depconf-" });
  yield* fileSystem.writeFileString(path.join(root, "package.json"), JSON.stringify(manifest));
  return root;
});

it.effect("flags an internal-scoped dependency that also exists publicly", () =>
  Effect.gen(function* () {
    const root = yield* writeManifest({
      name: "app",
      dependencies: { "@acme/widgets": "^1.0.0", lodash: "^4.0.0" },
    });
    const service = yield* DependencyConfusionService.DependencyConfusionService;
    const result = yield* service.check({
      projectPath: root,
      internalScopes: ["@acme"],
      internalPackages: [],
      maxProbes: 100,
    });
    expect(result.internalDependencies).toBe(1);
    expect(result.findings.map((finding) => finding.package)).toEqual(["@acme/widgets"]);
  }).pipe(Effect.scoped, Effect.provide(testLayer(["@acme/widgets"]))),
);

it.effect("reports nothing when the internal name is not public", () =>
  Effect.gen(function* () {
    const root = yield* writeManifest({ name: "app", dependencies: { "@acme/widgets": "^1.0.0" } });
    const service = yield* DependencyConfusionService.DependencyConfusionService;
    const result = yield* service.check({
      projectPath: root,
      internalScopes: ["@acme"],
      internalPackages: [],
      maxProbes: 100,
    });
    expect(result.findings).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(testLayer([]))),
);

it.effect("requires at least one internal scope or package", () =>
  Effect.gen(function* () {
    const root = yield* writeManifest({ name: "app", dependencies: {} });
    const service = yield* DependencyConfusionService.DependencyConfusionService;
    const outcome = yield* service
      .check({ projectPath: root, internalScopes: [], internalPackages: [], maxProbes: 100 })
      .pipe(Effect.flip);
    expect(outcome.code).toBe("invalid_request");
  }).pipe(Effect.scoped, Effect.provide(testLayer([]))),
);
