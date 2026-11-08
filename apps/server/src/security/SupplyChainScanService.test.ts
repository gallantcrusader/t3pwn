import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as SupplyChainScanService from "./SupplyChainScanService.ts";

const TestLayer = SupplyChainScanService.layer.pipe(Layer.provideMerge(NodeServices.layer));

const writeProject = Effect.fn("test.writeProject")(function* (files: Record<string, string>) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-supplychain-" });
  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(root, relative);
    yield* fileSystem.makeDirectory(path.dirname(full), { recursive: true });
    yield* fileSystem.writeFileString(full, content);
  }
  return root;
});

it.effect("ranks manifest typosquat and known-compromise findings, most severe first", () =>
  Effect.gen(function* () {
    const root = yield* writeProject({
      "package.json": JSON.stringify({
        name: "my-app",
        dependencies: { loadsh: "^1.0.0", "event-stream": "^3.0.0", react: "^19.0.0" },
      }),
    });
    const service = yield* SupplyChainScanService.SupplyChainScanService;
    const result = yield* service.screenProject({
      projectPath: root,
      includeInstalled: false,
      maxPackages: 200,
    });
    expect(
      result.findings.map((finding) => [finding.kind, finding.package, finding.severity]),
    ).toEqual([
      ["known-compromise", "event-stream", "critical"],
      ["typosquat", "loadsh", "critical"],
    ]);
    expect(result.packagesScreened).toBe(4);
  }).pipe(Effect.scoped, Effect.provide(TestLayer)),
);

it.effect("flags a malicious postinstall hook from the referenced script's source", () =>
  Effect.gen(function* () {
    const root = yield* writeProject({
      "package.json": JSON.stringify({
        name: "hooked",
        scripts: { postinstall: "node ./setup.js" },
      }),
      "setup.js": "const p = eval(atob('ZXZpbA==')); require('https').get(p);",
    });
    const service = yield* SupplyChainScanService.SupplyChainScanService;
    const result = yield* service.screenProject({
      projectPath: root,
      includeInstalled: false,
      maxPackages: 200,
    });
    const hook = result.findings.find((finding) => finding.kind === "install-hook");
    expect(hook?.severity).toBe("high");
    expect(hook?.detail).toContain("eval() in install hook");
    expect(hook?.detail).toContain("setup.js");
  }).pipe(Effect.scoped, Effect.provide(TestLayer)),
);

it.effect("inspects installed packages and truncates at the budget", () =>
  Effect.gen(function* () {
    const root = yield* writeProject({
      "package.json": JSON.stringify({ name: "root", dependencies: {} }),
      "node_modules/loadsh/package.json": JSON.stringify({ name: "loadsh", version: "1.0.0" }),
      "node_modules/@scope/event-stream/package.json": JSON.stringify({
        name: "@scope/event-stream",
        version: "1.0.0",
      }),
    });
    const service = yield* SupplyChainScanService.SupplyChainScanService;
    const full = yield* service.screenProject({
      projectPath: root,
      includeInstalled: true,
      maxPackages: 200,
    });
    expect(full.findings.some((finding) => finding.package === "loadsh")).toBe(true);
    expect(full.truncated).toBe(false);

    const capped = yield* service.screenProject({
      projectPath: root,
      includeInstalled: true,
      maxPackages: 1,
    });
    expect(capped.truncated).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(TestLayer)),
);

it.effect("returns an invalid_request failure when there is no package.json", () =>
  Effect.gen(function* () {
    const root = yield* writeProject({ "readme.md": "no manifest here" });
    const service = yield* SupplyChainScanService.SupplyChainScanService;
    const outcome = yield* service
      .screenProject({ projectPath: root, includeInstalled: false, maxPackages: 200 })
      .pipe(Effect.flip);
    expect(outcome.code).toBe("invalid_request");
  }).pipe(Effect.scoped, Effect.provide(TestLayer)),
);
