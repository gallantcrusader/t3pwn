// oxlint-disable effecttsgo/node-builtin-import -- blobs are read from disk by the main-thread store.
import * as NodeFS from "node:fs";

import {
  type TrafficBodyInput,
  type TrafficBodyResult,
  type TrafficCompactResult,
  type TrafficDeleteHostInput,
  type TrafficDeleteResult,
  TrafficError,
  type TrafficHostsResult,
  type TrafficKey,
  type TrafficListInput,
  type TrafficListResult,
  type TrafficStats,
  TrafficExchangeDetail,
  TrafficExchangeSummary,
} from "@t3tools/contracts/traffic";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ServerConfig from "../config.ts";
import { TRAFFIC_PRAGMAS, trafficFtsTable, trafficTableStatements } from "./TrafficSchema.ts";

const isTrafficError = Schema.is(TrafficError);
const decodeError = (cause: unknown) =>
  isTrafficError(cause) ? cause : new TrafficError({ reason: "storage", cause });

const decodeSummaryRow = Schema.decodeUnknownEffect(TrafficExchangeSummary);
const decodeDetail = Schema.decodeEffect(TrafficExchangeDetail);

interface ExchangeRow {
  readonly id: number;
  readonly ts: number;
  readonly host: string;
  readonly port: number;
  readonly scheme: "http" | "https";
  readonly method: string;
  readonly url: string;
  readonly urlTemplate: string;
  readonly status: number;
  readonly contentType: string;
  readonly reqLen: number;
  readonly respLen: number;
  readonly durationMs: number;
  readonly threadId: string | null;
  readonly assessmentId: string | null;
  readonly error: string | null;
}

interface DetailRow extends ExchangeRow {
  readonly reqHead: string;
  readonly respHead: string;
  readonly reqBodyPreview: string;
  readonly respBodyPreview: string;
  readonly reqBodyHash: string | null;
  readonly respBodyHash: string | null;
  readonly reqBodyLen: number;
  readonly respBodyLen: number;
  readonly reqBodyTruncated: number;
  readonly respBodyTruncated: number;
}

interface BodyRow {
  readonly reqLen: number;
  readonly respLen: number;
  readonly inlineBody: Uint8Array | null;
  readonly blobPath: string | null;
  readonly blobSize: number | null;
}

const inlineBytes = (value: Uint8Array | null): Buffer =>
  value === null ? Buffer.alloc(0) : Buffer.from(value);

const ftsQuery = (query: string): string | null => {
  const trimmed = query.trim();
  if (trimmed.length < 3) return null;
  return `"${trimmed.replaceAll('"', '""')}"`;
};

const orderBy = (sort: TrafficListInput["sort"]): string => {
  switch (sort) {
    case "oldest":
      return "ts ASC, id ASC";
    case "largest":
      return "(req_len + resp_len) DESC, ts DESC";
    case "slowest":
      return "duration_ms DESC, ts DESC";
    case "newest":
    case undefined:
      return "ts DESC, id DESC";
  }
};

export interface TrafficStoreShape {
  readonly list: (input: TrafficListInput) => Effect.Effect<TrafficListResult, TrafficError>;
  readonly get: (input: TrafficKey) => Effect.Effect<TrafficExchangeDetail, TrafficError>;
  readonly body: (input: TrafficBodyInput) => Effect.Effect<TrafficBodyResult, TrafficError>;
  readonly hosts: () => Effect.Effect<TrafficHostsResult, TrafficError>;
  readonly stats: () => Effect.Effect<TrafficStats, TrafficError>;
  readonly deleteHost: (
    input: TrafficDeleteHostInput,
  ) => Effect.Effect<TrafficDeleteResult, TrafficError>;
  readonly deleteAll: () => Effect.Effect<TrafficDeleteResult, TrafficError>;
  readonly compact: () => Effect.Effect<TrafficCompactResult, TrafficError>;
}

export class TrafficStore extends Context.Service<TrafficStore, TrafficStoreShape>()(
  "t3/traffic/TrafficStore",
) {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const sql = yield* SqlClient.SqlClient;

  let ftsEnabled = false;
  let ftsReason: string | null = null;

  yield* fs.makeDirectory(config.trafficBlobsDir, { recursive: true });
  for (const pragma of TRAFFIC_PRAGMAS) {
    yield* sql.unsafe(pragma);
  }
  for (const statement of trafficTableStatements(false)) {
    yield* sql.unsafe(statement);
  }
  const ftsReady = yield* Effect.result(sql.unsafe(trafficFtsTable));
  if (ftsReady._tag === "Success") {
    ftsEnabled = true;
    ftsReason = null;
  } else {
    ftsReason = String(ftsReady.failure);
  }

  const requireRow = <A>(rows: ReadonlyArray<A>): Effect.Effect<A, TrafficError> =>
    rows.length === 0
      ? Effect.fail(new TrafficError({ reason: "not-found" }))
      : Effect.succeed(rows[0]!);

  const readBlobRange = (
    blobPath: string,
    offset: number,
    length: number,
    total: number,
  ): Effect.Effect<Buffer, TrafficError> =>
    Effect.tryPromise({
      try: async () => {
        const handle = await NodeFS.promises.open(blobPath, "r");
        try {
          const remaining = Math.max(0, total - offset);
          const size = Math.min(length, remaining);
          if (size === 0) return Buffer.alloc(0);
          const buffer = Buffer.alloc(size);
          const { bytesRead } = await handle.read(buffer, 0, size, offset);
          return buffer.subarray(0, bytesRead);
        } finally {
          await handle.close();
        }
      },
      catch: (cause) => new TrafficError({ reason: "storage", cause }),
    });

  const list = Effect.fn("TrafficStore.list")(function* (input: TrafficListInput) {
    const limit = input.limit ?? 50;
    const offset = input.offset ?? 0;
    const match = input.query === undefined ? null : ftsQuery(input.query);
    const likeQuery = input.query === undefined ? null : `%${input.query}%`;
    const filters = sql.and([
      sql`1 = 1`,
      ...(input.host === undefined ? [] : [sql`host = ${input.host}`]),
      ...(input.method === undefined ? [] : [sql`upper(method) = upper(${input.method})`]),
      ...(input.status === undefined ? [] : [sql`status = ${input.status}`]),
      ...(input.path === undefined ? [] : [sql`url_template LIKE ${`%${input.path}%`}`]),
      ...(input.minSize === undefined ? [] : [sql`(req_len + resp_len) >= ${input.minSize}`]),
      ...(match !== null
        ? [sql`id IN (SELECT rowid FROM traffic_fts WHERE traffic_fts MATCH ${match})`]
        : likeQuery === null
          ? []
          : [
              sql`(url LIKE ${likeQuery} OR req_head LIKE ${likeQuery} OR resp_head LIKE ${likeQuery}
                OR req_preview LIKE ${likeQuery} OR resp_preview LIKE ${likeQuery})`,
            ]),
    ]);

    const totalRows = yield* sql<{ readonly total: number }>`
      SELECT COUNT(*) AS total FROM traffic_exchanges WHERE ${filters}
    `;
    const rows = yield* sql<ExchangeRow>`
      SELECT id, ts, host, port, scheme, method, url,
        url_template AS "urlTemplate", status, content_type AS "contentType",
        req_len AS "reqLen", resp_len AS "respLen", duration_ms AS "durationMs",
        thread_id AS "threadId", assessment_id AS "assessmentId", error
      FROM traffic_exchanges WHERE ${filters}
      ORDER BY ${sql.literal(orderBy(input.sort))} LIMIT ${limit} OFFSET ${offset}
    `;
    const exchanges = yield* Effect.forEach(rows, (row) =>
      decodeSummaryRow(row).pipe(Effect.mapError(decodeError)),
    );
    return { exchanges, total: totalRows[0]?.total ?? 0 };
  }, NodeSqliteClient.readOnly);

  const get = Effect.fn("TrafficStore.get")(function* (input: TrafficKey) {
    const rows = yield* sql<DetailRow>`
      SELECT e.id, e.ts, e.host, e.port, e.scheme, e.method, e.url,
        e.url_template AS "urlTemplate", e.status, e.content_type AS "contentType",
        e.req_len AS "reqLen", e.resp_len AS "respLen", e.duration_ms AS "durationMs",
        e.thread_id AS "threadId", e.assessment_id AS "assessmentId", e.error,
        COALESCE(b.req_head, '') AS "reqHead", COALESCE(b.resp_head, '') AS "respHead",
        COALESCE(b.req_preview, '') AS "reqBodyPreview",
        COALESCE(b.resp_preview, '') AS "respBodyPreview",
        b.req_blob AS "reqBodyHash", b.resp_blob AS "respBodyHash",
        COALESCE(b.req_body_len, 0) AS "reqBodyLen",
        COALESCE(b.resp_body_len, 0) AS "respBodyLen",
        COALESCE(b.req_body_truncated, 0) AS "reqBodyTruncated",
        COALESCE(b.resp_body_truncated, 0) AS "respBodyTruncated"
      FROM traffic_exchanges e
      LEFT JOIN traffic_bodies b ON b.exchange_id = e.id
      WHERE e.id = ${input.id}
    `;
    const row = yield* requireRow(rows);
    return yield* decodeDetail({
      ...row,
      reqBodyTruncated: row.reqBodyTruncated !== 0,
      respBodyTruncated: row.respBodyTruncated !== 0,
    }).pipe(Effect.mapError(decodeError));
  }, NodeSqliteClient.readOnly);

  const body = Effect.fn("TrafficStore.body")(function* (input: TrafficBodyInput) {
    const side = input.side;
    const rows = yield* sql<BodyRow>`
      SELECT
        b.req_body_len AS "reqLen", b.resp_body_len AS "respLen",
        ${side === "request" ? sql`b.req_body` : sql`b.resp_body`} AS "inlineBody",
        (SELECT path FROM traffic_blobs
          WHERE hash = ${side === "request" ? sql`b.req_blob` : sql`b.resp_blob`}) AS "blobPath",
        (SELECT size FROM traffic_blobs
          WHERE hash = ${side === "request" ? sql`b.req_blob` : sql`b.resp_blob`}) AS "blobSize"
      FROM traffic_bodies b WHERE b.exchange_id = ${input.id}
    `;
    const row = yield* requireRow(rows);
    const impliedTotal = side === "request" ? row.reqLen : row.respLen;
    const total = row.blobSize ?? Math.min(impliedTotal, inlineBytes(row.inlineBody).length);
    const offset = Math.min(input.offset ?? 0, total);
    const length = input.length ?? 1_048_576;
    const data =
      row.blobPath !== null
        ? yield* readBlobRange(row.blobPath, offset, length, total)
        : inlineBytes(row.inlineBody).subarray(offset, offset + length);
    const nextOffset = offset + data.length < total ? offset + data.length : null;
    return {
      dataBase64: data.toString("base64"),
      total,
      nextOffset,
    } satisfies TrafficBodyResult;
  }, NodeSqliteClient.readOnly);

  const hosts = Effect.fn("TrafficStore.hosts")(function* () {
    const rows = yield* sql<{ readonly host: string; readonly count: number }>`
      SELECT host, COUNT(*) AS count FROM traffic_exchanges GROUP BY host ORDER BY count DESC, host ASC
    `;
    return {
      hosts: rows,
      total: rows.reduce((sum, row) => sum + row.count, 0),
    } satisfies TrafficHostsResult;
  }, NodeSqliteClient.readOnly);

  const stats = Effect.fn("TrafficStore.stats")(function* () {
    const totals = yield* sql<{
      readonly exchanges: number;
      readonly hosts: number;
      readonly requestBytes: number;
      readonly responseBytes: number;
    }>`
      SELECT COUNT(*) AS exchanges, COUNT(DISTINCT host) AS hosts,
        COALESCE(SUM(req_len), 0) AS "requestBytes",
        COALESCE(SUM(resp_len), 0) AS "responseBytes"
      FROM traffic_exchanges
    `;
    const blobs = yield* sql<{ readonly blobBytes: number; readonly blobCount: number }>`
      SELECT COALESCE(SUM(size), 0) AS "blobBytes", COUNT(*) AS "blobCount" FROM traffic_blobs
    `;
    const fileSize = yield* fs.stat(config.trafficDbPath).pipe(
      Effect.map((stat) => Number(stat.size)),
      Effect.orElseSucceed(() => 0),
    );
    return {
      exchanges: totals[0]?.exchanges ?? 0,
      hosts: totals[0]?.hosts ?? 0,
      requestBytes: totals[0]?.requestBytes ?? 0,
      responseBytes: totals[0]?.responseBytes ?? 0,
      blobBytes: blobs[0]?.blobBytes ?? 0,
      blobCount: blobs[0]?.blobCount ?? 0,
      databaseBytes: fileSize,
      ftsEnabled,
      ftsReason,
    } satisfies TrafficStats;
  }, NodeSqliteClient.readOnly);

  const deleteHost = Effect.fn("TrafficStore.deleteHost")(function* (
    input: TrafficDeleteHostInput,
  ) {
    const rows = yield* sql<{ readonly id: number; readonly bytes: number }>`
      SELECT id, (req_len + resp_len) AS bytes FROM traffic_exchanges WHERE host = ${input.host}
    `;
    if (rows.length === 0) return { deleted: 0, reclaimedBytes: 0 } satisfies TrafficDeleteResult;
    const ids = rows.map((row) => row.id);
    yield* sql`DELETE FROM traffic_fts WHERE rowid IN ${sql.in(ids)}`.pipe(Effect.ignore);
    yield* sql`DELETE FROM traffic_exchanges WHERE host = ${input.host}`;
    const removed = yield* gcBlobs(sql, fs);
    return {
      deleted: rows.length,
      reclaimedBytes: rows.reduce((sum, row) => sum + row.bytes, 0) + removed.reclaimedBytes,
    } satisfies TrafficDeleteResult;
  });

  const deleteAll = Effect.fn("TrafficStore.deleteAll")(function* () {
    const rows = yield* sql<{ readonly bytes: number }>`
      SELECT (req_len + resp_len) AS bytes FROM traffic_exchanges
    `;
    yield* sql`DELETE FROM traffic_fts`.pipe(Effect.ignore);
    yield* sql`DELETE FROM traffic_exchanges`;
    const removed = yield* gcBlobs(sql, fs);
    return {
      deleted: rows.length,
      reclaimedBytes: rows.reduce((sum, row) => sum + row.bytes, 0) + removed.reclaimedBytes,
    } satisfies TrafficDeleteResult;
  });

  const compact = Effect.fn("TrafficStore.compact")(function* () {
    const removed = yield* gcBlobs(sql, fs);
    yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`.pipe(Effect.ignore);
    const vacuumed = yield* sql`VACUUM`.pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    return {
      reclaimedBytes: removed.reclaimedBytes,
      blobsDeleted: removed.blobsDeleted,
      vacuumed,
    } satisfies TrafficCompactResult;
  });

  const withTrafficErrors = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.mapError(decodeError));

  return TrafficStore.of({
    list: Effect.fn("TrafficStore.listRpc")((input) => withTrafficErrors(list(input))),
    get: Effect.fn("TrafficStore.getRpc")((input) => withTrafficErrors(get(input))),
    body: Effect.fn("TrafficStore.bodyRpc")((input) => withTrafficErrors(body(input))),
    hosts: Effect.fn("TrafficStore.hostsRpc")(() => withTrafficErrors(hosts())),
    stats: Effect.fn("TrafficStore.statsRpc")(() => withTrafficErrors(stats())),
    deleteHost: Effect.fn("TrafficStore.deleteHostRpc")((input) =>
      withTrafficErrors(deleteHost(input)),
    ),
    deleteAll: Effect.fn("TrafficStore.deleteAllRpc")(() => withTrafficErrors(deleteAll())),
    compact: Effect.fn("TrafficStore.compactRpc")(() => withTrafficErrors(compact())),
  });
});

/** Recompute blob reference counts from bodies and delete unreferenced files. */
const gcBlobs = Effect.fn("TrafficStore.gcBlobs")(function* (
  sql: SqlClient.SqlClient,
  fs: FileSystem.FileSystem,
) {
  yield* sql`
    UPDATE traffic_blobs SET refs = (
      SELECT COUNT(*) FROM traffic_bodies
      WHERE traffic_bodies.req_blob = traffic_blobs.hash
        OR traffic_bodies.resp_blob = traffic_blobs.hash
    )
  `;
  const dead = yield* sql<{ readonly hash: string; readonly path: string; readonly size: number }>`
    SELECT hash, path, size FROM traffic_blobs WHERE refs <= 0
  `;
  let reclaimedBytes = 0;
  let blobsDeleted = 0;
  for (const blob of dead) {
    yield* fs.remove(blob.path).pipe(Effect.ignore);
    reclaimedBytes += blob.size;
    blobsDeleted += 1;
  }
  yield* sql`DELETE FROM traffic_blobs WHERE refs <= 0`;
  return { reclaimedBytes, blobsDeleted };
});

export const layer: Layer.Layer<
  TrafficStore,
  never,
  ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path
> = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(config.trafficDir, { recursive: true });
    return Layer.effect(TrafficStore, make).pipe(
      Layer.provide(
        NodeSqliteClient.layer({
          filename: config.trafficDbPath,
          readerWorker: true,
          writerWorker: true,
          spanAttributes: {
            "db.name": path.basename(config.trafficDbPath),
            "service.name": "t3code-server",
          },
        }),
      ),
    );
  }),
).pipe(Layer.orDie);
