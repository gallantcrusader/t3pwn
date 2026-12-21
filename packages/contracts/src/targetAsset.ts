import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export const TargetAssetId = TrimmedNonEmptyString.pipe(Schema.brand("TargetAssetId"));
export type TargetAssetId = typeof TargetAssetId.Type;
export const TargetCompanyId = TrimmedNonEmptyString.pipe(Schema.brand("TargetCompanyId"));
export type TargetCompanyId = typeof TargetCompanyId.Type;

export const TargetAssetType = Schema.Literals([
  "root_domain",
  "subdomain",
  "ip",
  "app",
  "service",
  "endpoint",
]);
export type TargetAssetType = typeof TargetAssetType.Type;

export const TargetAssetCompanySource = Schema.Literals(["explicit", "scope"]);
export type TargetAssetCompanySource = typeof TargetAssetCompanySource.Type;

const nullableString = Schema.NullOr(Schema.String);
const stringArray = Schema.Array(Schema.String);
const recordArray = Schema.Array(Schema.Record(Schema.String, Schema.Unknown));
const extraRecord = Schema.Record(Schema.String, Schema.Unknown);

export const TargetAsset = Schema.Struct({
  id: TargetAssetId,
  type: TargetAssetType,
  companyId: Schema.NullOr(TargetCompanyId),
  companySource: TargetAssetCompanySource,
  domain: nullableString,
  rootDomain: nullableString,
  ip: nullableString,
  cSegment: nullableString,
  port: Schema.NullOr(PositiveInt),
  icp: nullableString,
  boundDomains: stringArray,
  openPorts: recordArray,
  recordType: nullableString,
  recordValue: stringArray,
  bundleId: nullableString,
  appName: nullableString,
  category: nullableString,
  appDescription: nullableString,
  url: nullableString,
  serviceType: nullableString,
  serviceName: nullableString,
  faviconMmh3: nullableString,
  statusCode: Schema.NullOr(NonNegativeInt),
  contentLength: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  pageTitle: nullableString,
  technologies: stringArray,
  auth: recordArray,
  method: nullableString,
  params: recordArray,
  extra: extraRecord,
  createdAt: IsoDateTime,
  lastSeen: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type TargetAsset = typeof TargetAsset.Type;

export const TargetAssetInput = Schema.Struct({
  type: TargetAssetType,
  companyId: Schema.optional(Schema.NullOr(TargetCompanyId)),
  companySource: Schema.optional(TargetAssetCompanySource),
  domain: Schema.optional(nullableString),
  rootDomain: Schema.optional(nullableString),
  ip: Schema.optional(nullableString),
  cSegment: Schema.optional(nullableString),
  port: Schema.optional(Schema.NullOr(PositiveInt)),
  icp: Schema.optional(nullableString),
  boundDomains: Schema.optional(stringArray),
  openPorts: Schema.optional(recordArray),
  recordType: Schema.optional(nullableString),
  recordValue: Schema.optional(stringArray),
  bundleId: Schema.optional(nullableString),
  appName: Schema.optional(nullableString),
  category: Schema.optional(nullableString),
  appDescription: Schema.optional(nullableString),
  url: Schema.optional(nullableString),
  serviceType: Schema.optional(nullableString),
  serviceName: Schema.optional(nullableString),
  faviconMmh3: Schema.optional(nullableString),
  statusCode: Schema.optional(Schema.NullOr(NonNegativeInt)),
  contentLength: Schema.optional(Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))),
  pageTitle: Schema.optional(nullableString),
  technologies: Schema.optional(stringArray),
  auth: Schema.optional(recordArray),
  method: Schema.optional(nullableString),
  params: Schema.optional(recordArray),
  extra: Schema.optional(extraRecord),
});
export type TargetAssetInput = typeof TargetAssetInput.Type;

export const TargetAssetUpsertInput = Schema.Struct({
  assets: Schema.Array(TargetAssetInput).check(Schema.isMaxLength(200)),
  projectId: Schema.optional(ProjectId),
  assessmentId: Schema.optional(TrimmedNonEmptyString),
});
export type TargetAssetUpsertInput = typeof TargetAssetUpsertInput.Type;

export const TargetAssetListInput = Schema.Struct({
  projectId: Schema.optional(ProjectId),
  assessmentId: Schema.optional(TrimmedNonEmptyString),
  type: Schema.optional(TargetAssetType),
  companyId: Schema.optional(TargetCompanyId),
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
  dsl: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  offset: Schema.optional(NonNegativeInt),
});
export type TargetAssetListInput = typeof TargetAssetListInput.Type;

export const TargetAssetListResult = Schema.Struct({
  assets: Schema.Array(TargetAsset),
  total: NonNegativeInt,
});
export type TargetAssetListResult = typeof TargetAssetListResult.Type;

export const TargetAssetKey = Schema.Struct({ id: TargetAssetId });
export type TargetAssetKey = typeof TargetAssetKey.Type;

export const TargetCompany = Schema.Struct({
  id: TargetCompanyId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  nkey: TrimmedNonEmptyString,
  logo: nullableString,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type TargetCompany = typeof TargetCompany.Type;

export const TargetCompanyScopeKind = Schema.Literals(["domain", "ip", "cidr", "icp", "keyword"]);
export type TargetCompanyScopeKind = typeof TargetCompanyScopeKind.Type;

export const TargetCompanyScopeRule = Schema.Struct({
  id: TrimmedNonEmptyString,
  companyId: TargetCompanyId,
  kind: TargetCompanyScopeKind,
  value: TrimmedNonEmptyString,
  raw: TrimmedNonEmptyString,
  reason: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
});
export type TargetCompanyScopeRule = typeof TargetCompanyScopeRule.Type;

export const TargetCompanyScopeInput = Schema.Struct({
  company: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  scope: Schema.String.check(Schema.isMaxLength(32_000)),
  reason: Schema.String.check(Schema.isMaxLength(2_000)),
  logo: Schema.optional(Schema.String.check(Schema.isMaxLength(2_048))),
});
export type TargetCompanyScopeInput = typeof TargetCompanyScopeInput.Type;

export const TargetCompanyKey = Schema.Struct({ id: TargetCompanyId });
export type TargetCompanyKey = typeof TargetCompanyKey.Type;

export class TargetAssetError extends Schema.TaggedError<TargetAssetError>()("TargetAssetError", {
  reason: Schema.Literals(["not-found", "invalid", "storage"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "not-found":
        return "The target asset was not found.";
      case "invalid":
        return "The target asset is not valid.";
      case "storage":
        return "The target asset could not be saved or loaded.";
    }
  }
}

export const TargetAssetCountsInput = Schema.Struct({ projectId: ProjectId });
export type TargetAssetCountsInput = typeof TargetAssetCountsInput.Type;

export const TargetAssetCounts = Schema.Struct({
  total: NonNegativeInt,
  byType: Schema.Record(Schema.String, NonNegativeInt),
  companies: Schema.Array(
    Schema.Struct({
      companyId: TargetCompanyId,
      name: Schema.String,
      count: NonNegativeInt,
    }),
  ),
});
export type TargetAssetCounts = typeof TargetAssetCounts.Type;

/** Fills missing DNS and HTTP metadata for existing project/assessment assets without adding scope. */
export const AssetEnrichInput = Schema.Struct({
  projectId: ProjectId,
  assessmentId: Schema.optional(TrimmedNonEmptyString),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
});
export type AssetEnrichInput = typeof AssetEnrichInput.Type;

export const AssetEnrichResult = Schema.Struct({
  checked: NonNegativeInt,
  updated: NonNegativeInt,
  skippedOutOfScope: NonNegativeInt,
  failed: NonNegativeInt,
});
export type AssetEnrichResult = typeof AssetEnrichResult.Type;
