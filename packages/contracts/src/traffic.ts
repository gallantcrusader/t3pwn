import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const TrafficExchangeId = PositiveInt.pipe(Schema.brand("TrafficExchangeId"));
export type TrafficExchangeId = typeof TrafficExchangeId.Type;

export const TrafficSnapshotId = TrimmedNonEmptyString.pipe(Schema.brand("TrafficSnapshotId"));
export type TrafficSnapshotId = typeof TrafficSnapshotId.Type;

export const TrafficScheme = Schema.Literals(["http", "https"]);
export type TrafficScheme = typeof TrafficScheme.Type;

export const TrafficBodySide = Schema.Literals(["request", "response"]);
export type TrafficBodySide = typeof TrafficBodySide.Type;

export const TrafficSort = Schema.Literals(["newest", "oldest", "largest", "slowest"]);
export type TrafficSort = typeof TrafficSort.Type;

export const TrafficExchangeSummary = Schema.Struct({
  id: TrafficExchangeId,
  ts: NonNegativeInt,
  host: TrimmedNonEmptyString.check(Schema.isMaxLength(253)),
  port: PositiveInt,
  scheme: TrafficScheme,
  method: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  url: Schema.String.check(Schema.isMaxLength(8_192)),
  urlTemplate: Schema.String.check(Schema.isMaxLength(8_192)),
  status: NonNegativeInt,
  contentType: Schema.String.check(Schema.isMaxLength(512)),
  reqLen: NonNegativeInt,
  respLen: NonNegativeInt,
  durationMs: NonNegativeInt,
  threadId: Schema.NullOr(Schema.String),
  assessmentId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String.check(Schema.isMaxLength(2_048))),
});
export type TrafficExchangeSummary = typeof TrafficExchangeSummary.Type;

export const TrafficExchangeDetail = Schema.Struct({
  ...TrafficExchangeSummary.fields,
  reqHead: Schema.String,
  respHead: Schema.String,
  reqBodyPreview: Schema.String,
  respBodyPreview: Schema.String,
  reqBodyHash: Schema.NullOr(Schema.String),
  respBodyHash: Schema.NullOr(Schema.String),
  reqBodyLen: NonNegativeInt,
  respBodyLen: NonNegativeInt,
  reqBodyTruncated: Schema.Boolean,
  respBodyTruncated: Schema.Boolean,
});
export type TrafficExchangeDetail = typeof TrafficExchangeDetail.Type;

export const TrafficHostCount = Schema.Struct({
  host: TrimmedNonEmptyString,
  count: NonNegativeInt,
});
export type TrafficHostCount = typeof TrafficHostCount.Type;

export const TrafficListInput = Schema.Struct({
  host: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(253))),
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
  method: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(32))),
  status: Schema.optional(NonNegativeInt.check(Schema.isLessThanOrEqualTo(999))),
  path: Schema.optional(Schema.String.check(Schema.isMaxLength(2_048))),
  minSize: Schema.optional(NonNegativeInt),
  sort: Schema.optional(TrafficSort),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  offset: Schema.optional(NonNegativeInt),
});
export type TrafficListInput = typeof TrafficListInput.Type;

export const TrafficListResult = Schema.Struct({
  exchanges: Schema.Array(TrafficExchangeSummary),
  total: NonNegativeInt,
});
export type TrafficListResult = typeof TrafficListResult.Type;

export const TrafficHostsResult = Schema.Struct({
  hosts: Schema.Array(TrafficHostCount),
  total: NonNegativeInt,
});
export type TrafficHostsResult = typeof TrafficHostsResult.Type;

export const TrafficKey = Schema.Struct({ id: TrafficExchangeId });
export type TrafficKey = typeof TrafficKey.Type;

export const TrafficBodyInput = Schema.Struct({
  id: TrafficExchangeId,
  side: TrafficBodySide,
  offset: Schema.optional(NonNegativeInt),
  length: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_048_576 }))),
});
export type TrafficBodyInput = typeof TrafficBodyInput.Type;

export const TrafficBodyResult = Schema.Struct({
  dataBase64: Schema.String,
  total: NonNegativeInt,
  nextOffset: Schema.NullOr(NonNegativeInt),
});
export type TrafficBodyResult = typeof TrafficBodyResult.Type;

export const TrafficDeleteHostInput = Schema.Struct({
  host: TrimmedNonEmptyString.check(Schema.isMaxLength(253)),
});
export type TrafficDeleteHostInput = typeof TrafficDeleteHostInput.Type;

export const TrafficDeleteResult = Schema.Struct({
  deleted: NonNegativeInt,
  reclaimedBytes: NonNegativeInt,
});
export type TrafficDeleteResult = typeof TrafficDeleteResult.Type;

export const TrafficCompactResult = Schema.Struct({
  reclaimedBytes: NonNegativeInt,
  blobsDeleted: NonNegativeInt,
  vacuumed: Schema.Boolean,
});
export type TrafficCompactResult = typeof TrafficCompactResult.Type;

export const TrafficStats = Schema.Struct({
  exchanges: NonNegativeInt,
  hosts: NonNegativeInt,
  requestBytes: NonNegativeInt,
  responseBytes: NonNegativeInt,
  blobBytes: NonNegativeInt,
  blobCount: NonNegativeInt,
  databaseBytes: NonNegativeInt,
  ftsEnabled: Schema.Boolean,
  ftsReason: Schema.NullOr(Schema.String),
});
export type TrafficStats = typeof TrafficStats.Type;

/** The MITM proxy's runtime state, for diagnostics and the traffic page. */
export const TrafficProxyStatus = Schema.Struct({
  state: Schema.Literals(["stopped", "starting", "running", "failed"]),
  address: Schema.NullOr(Schema.String),
  caPath: Schema.NullOr(Schema.String),
  caFingerprint: Schema.NullOr(Schema.String),
  upstreamProxy: Schema.NullOr(Schema.String),
  passthrough: Schema.Array(Schema.String),
  counters: Schema.Struct({
    exchanges: NonNegativeInt,
    tunnels: NonNegativeInt,
    interceptFailures: NonNegativeInt,
  }),
  lastError: Schema.NullOr(Schema.String),
});
export type TrafficProxyStatus = typeof TrafficProxyStatus.Type;

export const TrafficEvidenceSnapshot = Schema.Struct({
  id: TrafficSnapshotId,
  sourceTrafficId: TrafficExchangeId,
  capturedAt: NonNegativeInt,
  url: Schema.String.check(Schema.isMaxLength(8_192)),
  method: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  status: NonNegativeInt,
  contentType: Schema.String.check(Schema.isMaxLength(512)),
  reqHead: Schema.String,
  respHead: Schema.String,
  reqHash: Schema.String,
  respHash: Schema.String,
  reqLen: NonNegativeInt,
  respLen: NonNegativeInt,
  reqBodyPreview: Schema.String,
  respBodyPreview: Schema.String,
  reqBodyLen: NonNegativeInt,
  respBodyLen: NonNegativeInt,
  reqBodyTruncated: Schema.Boolean,
  respBodyTruncated: Schema.Boolean,
  createdAt: IsoDateTime,
});
export type TrafficEvidenceSnapshot = typeof TrafficEvidenceSnapshot.Type;

export const TrafficSnapshotInput = Schema.Struct({
  exchangeId: TrafficExchangeId,
});
export type TrafficSnapshotInput = typeof TrafficSnapshotInput.Type;

export const TrafficSnapshotBodyInput = Schema.Struct({
  snapshotId: TrafficSnapshotId,
  side: TrafficBodySide,
  offset: Schema.optional(NonNegativeInt),
  length: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_048_576 }))),
});
export type TrafficSnapshotBodyInput = typeof TrafficSnapshotBodyInput.Type;

export class TrafficError extends Schema.TaggedError<TrafficError>()("TrafficError", {
  reason: Schema.Literals(["not-found", "invalid", "unavailable", "storage"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "not-found":
        return "The traffic exchange or snapshot was not found.";
      case "invalid":
        return "The traffic request is not valid.";
      case "unavailable":
        return "Traffic capture is not available.";
      case "storage":
        return "Captured traffic could not be saved or loaded.";
    }
  }
}
