import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as CodeSecurityScanService from "./CodeSecurityScanService.ts";

const TestLayer = CodeSecurityScanService.layer.pipe(Layer.provideMerge(NodeServices.layer));

const writeTree = Effect.fn("test.writeTree")(function* (files: Record<string, string>) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-codescan-" });
  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(root, relative);
    yield* fileSystem.makeDirectory(path.dirname(full), { recursive: true });
    yield* fileSystem.writeFileString(full, content);
  }
  return root;
});

it.effect("scans a directory and reports findings most severe first", () =>
  Effect.gen(function* () {
    const root = yield* writeTree({
      "api.py": "import pickle\ndata = pickle.loads(request.body)\n",
      "auth.ts": "const t = createHash('md5').update(password).digest('hex')\n",
      "node_modules/evil/index.js": "eval(`run(${x})`)\n",
    });
    const service = yield* CodeSecurityScanService.CodeSecurityScanService;
    const result = yield* service.scan({ path: root, maxFiles: 800 });
    const detectors = result.findings.map((finding) => finding.detector);
    expect(detectors).toContain("python-pickle");
    expect(detectors).toContain("weak-hash");
    // node_modules is skipped.
    expect(detectors).not.toContain("dynamic-code-exec");
    expect(result.findings[0]?.severity).toBe("critical");
  }).pipe(Effect.scoped, Effect.provide(TestLayer)),
);

it.effect("scans a single file", () =>
  Effect.gen(function* () {
    const root = yield* writeTree({ "x.js": "const o = unserialize(req.body)\n" });
    const service = yield* CodeSecurityScanService.CodeSecurityScanService;
    const path = yield* Path.Path;
    const result = yield* service.scan({ path: path.join(root, "x.js"), maxFiles: 800 });
    expect(result.filesScanned).toBe(1);
    expect(result.findings[0]?.detector).toBe("node-insecure-deserialize");
  }).pipe(Effect.scoped, Effect.provide(TestLayer)),
);

it.effect("fails with invalid_request for a missing path", () =>
  Effect.gen(function* () {
    const service = yield* CodeSecurityScanService.CodeSecurityScanService;
    const outcome = yield* service
      .scan({ path: "/does/not/exist", maxFiles: 800 })
      .pipe(Effect.flip);
    expect(outcome.code).toBe("invalid_request");
  }).pipe(Effect.scoped, Effect.provide(TestLayer)),
);
