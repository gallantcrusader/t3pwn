import { describe, expect, it } from "@effect/vitest";
import type { AssessmentTarget } from "@t3tools/contracts/assessment";
import type { TargetAsset } from "@t3tools/contracts/targetAsset";
import { TargetAssetId } from "@t3tools/contracts/targetAsset";
import { evaluateAssetGate } from "./AssetGate.ts";

const asset = {
  id: TargetAssetId.make("asset-1"),
  type: "root_domain",
  companyId: null,
  companySource: "explicit",
  domain: "login.example.com",
  rootDomain: null,
  ip: null,
  cSegment: null,
  port: null,
  icp: null,
  boundDomains: [],
  openPorts: [],
  recordType: null,
  recordValue: [],
  bundleId: null,
  appName: null,
  category: null,
  appDescription: null,
  url: null,
  serviceType: null,
  serviceName: null,
  faviconMmh3: null,
  statusCode: null,
  contentLength: null,
  pageTitle: null,
  technologies: [],
  auth: [],
  method: null,
  params: [],
  extra: {},
  createdAt: "2026-01-01",
  lastSeen: "2026-01-01",
  updatedAt: "2026-01-01",
} satisfies TargetAsset;

const target = (value: string): AssessmentTarget => ({
  id: "target-1",
  assessmentId: "assessment-1" as never,
  kind: "asset",
  value,
  assetId: null,
  source: "auto",
  reason: "",
  createdAt: "2026-01-01",
});

describe("evaluateAssetGate", () => {
  it("allows an asset covered by a target identity", () => {
    expect(evaluateAssetGate([target("login.example.com")], asset)).toMatchObject({
      allowed: true,
      matchedTargetId: "target-1",
    });
  });

  it("denies an asset without a covering target", () => {
    expect(evaluateAssetGate([target("other.example.com")], asset)).toMatchObject({
      allowed: false,
      matchedTargetId: null,
    });
  });
});
