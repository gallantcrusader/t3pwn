import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as SupplyChainScanService from "./SupplyChainScanService.ts";
import * as CodeSecurityScanService from "./CodeSecurityScanService.ts";
import * as SecurityAuditService from "./SecurityAuditService.ts";

const TestLayer = SecurityAuditService.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(SupplyChainScanService.layer, CodeSecurityScanService.layer)),
  Layer.provideMerge(NodeServices.layer),
);

const writeTree = Effect.fn("test.writeTree")(function* (files: Record<string, string>) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-audit-" });
  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(root, relative);
    yield* fileSystem.makeDirectory(path.dirname(full), { recursive: true });
    yield* fileSystem.writeFileString(full, content);
  }
  return root;
});

it.effect("aggregates supply-chain and code findings, most severe first", () =>
  Effect.gen(function* () {
    const root = yield* writeTree({
      "package.json": JSON.stringify({ name: "app", dependencies: { loadsh: "^1.0.0" } }),
      "api.py": "import pickle\ndata = pickle.loads(req.body)\n",
    });
    const service = yield* SecurityAuditService.SecurityAuditService;
    const result = yield* service.audit({ path: root, includeInstalled: false, maxFiles: 800 });
    const categories = result.findings.map((finding) => finding.category);
    expect(categories).toContain("supply-chain");
    expect(categories).toContain("unsafe-deserialization");
    expect(result.counts.critical).toBeGreaterThan(0);
    expect(result.findings[0]?.severity).toBe("critical");
  }).pipe(Effect.scoped, Effect.provide(TestLayer)),
);

it.effect("scans code even when there is no package.json", () =>
  Effect.gen(function* () {
    const root = yield* writeTree({ "x.js": "const o = unserialize(req.body)\n" });
    const service = yield* SecurityAuditService.SecurityAuditService;
    const result = yield* service.audit({ path: root, includeInstalled: false, maxFiles: 800 });
    expect(result.findings.some((finding) => finding.category === "unsafe-deserialization")).toBe(
      true,
    );
  }).pipe(Effect.scoped, Effect.provide(TestLayer)),
);
