// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- the proxy worker writes SQLite and blobs synchronously.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import {
  TRAFFIC_BODY_CAPTURE_MAX_BYTES,
  TRAFFIC_BODY_INLINE_MAX_BYTES,
  TRAFFIC_PRAGMAS,
  bodyPreview,
  trafficFtsTable,
  trafficTableStatements,
} from "./TrafficSchema.ts";

export interface TrafficFlow {
  readonly ts: number;
  readonly host: string;
  readonly port: number;
  readonly scheme: "http" | "https";
  readonly method: string;
  readonly url: string;
  readonly status: number;
  readonly contentType: string;
  readonly reqHead: string;
  readonly respHead: string;
  readonly reqBody: Buffer;
  readonly respBody: Buffer;
  /** True wire lengths, before the proxy's capture cap. Default to the captured lengths. */
  readonly reqLen?: number;
  readonly respLen?: number;
  readonly durationMs: number;
  readonly threadId?: string | null;
  readonly assessmentId?: string | null;
  readonly error?: string | null;
}

export interface TrafficWriterStats {
  readonly exchanges: number;
  readonly dropped: number;
}

const sha256 = (body: Buffer): string => NodeCrypto.createHash("sha256").update(body).digest("hex");

/** Path and query may carry ids and tokens; keep the shape for grouping and the full URL for display. */
const urlTemplateOf = (url: string): string => {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return url;
  }
};

/**
 * Synchronous writer for the proxy worker. The worker owns the only writer connection; the main
 * thread reads through a second WAL connection.
 */
export class TrafficWriter {
  private db: NodeSqlite.DatabaseSync | null = null;
  private fts = false;
  private readonly stats = { exchanges: 0, dropped: 0 };

  private readonly databasePath: string;
  private readonly blobsDir: string;

  constructor(databasePath: string, blobsDir: string) {
    this.databasePath = databasePath;
    this.blobsDir = blobsDir;
  }

  open(): void {
    if (this.db !== null) return;
    NodeFS.mkdirSync(this.blobsDir, { recursive: true });
    const db = new NodeSqlite.DatabaseSync(this.databasePath);
    for (const pragma of TRAFFIC_PRAGMAS) db.exec(pragma);
    for (const statement of trafficTableStatements(false)) db.exec(statement);
    try {
      db.exec(trafficFtsTable);
      this.fts = true;
    } catch {
      this.fts = false;
    }
    this.db = db;
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }

  counters(): TrafficWriterStats {
    return { ...this.stats };
  }

  record(flow: TrafficFlow): number | null {
    const db = this.db;
    if (db === null) return null;
    const exchange = this.prepareExchange(flow);
    const bodies = this.prepareBodies(db, flow);
    try {
      db.exec("BEGIN IMMEDIATE");
      const result = db
        .prepare(
          `INSERT INTO traffic_exchanges (
            ts, host, port, scheme, method, url, url_template, status, content_type,
            req_len, resp_len, duration_ms, thread_id, assessment_id, error
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          flow.ts,
          flow.host,
          flow.port,
          flow.scheme,
          flow.method,
          flow.url,
          urlTemplateOf(flow.url),
          flow.status,
          flow.contentType,
          flow.reqBody.length,
          flow.respBody.length,
          Math.max(0, Math.round(flow.durationMs)),
          flow.threadId ?? null,
          flow.assessmentId ?? null,
          flow.error ?? null,
        );
      const id = Number(result.lastInsertRowid);
      db.prepare(
        `INSERT INTO traffic_bodies (
          exchange_id, req_head, resp_head, req_body, resp_body, req_blob, resp_blob,
          req_preview, resp_preview, req_body_len, resp_body_len,
          req_body_truncated, resp_body_truncated
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        flow.reqHead,
        flow.respHead,
        exchange.reqInline,
        exchange.respInline,
        bodies.reqBlob,
        bodies.respBlob,
        exchange.reqPreview,
        exchange.respPreview,
        exchange.reqLen,
        exchange.respLen,
        exchange.reqTruncated ? 1 : 0,
        exchange.respTruncated ? 1 : 0,
      );
      if (this.fts) {
        db.prepare(
          `INSERT INTO traffic_fts (rowid, host, url, req_head, resp_head, req_preview, resp_preview)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          flow.host,
          flow.url,
          flow.reqHead,
          flow.respHead,
          exchange.reqPreview,
          exchange.respPreview,
        );
      }
      db.exec("COMMIT");
      this.stats.exchanges += 1;
      return id;
    } catch {
      this.stats.dropped += 1;
      try {
        db.exec("ROLLBACK");
      } catch {
        // The transaction may already be gone; the flow is still dropped.
      }
      return null;
    }
  }

  private prepareExchange(flow: TrafficFlow) {
    const reqCaptured = flow.reqBody.subarray(0, TRAFFIC_BODY_CAPTURE_MAX_BYTES);
    const respCaptured = flow.respBody.subarray(0, TRAFFIC_BODY_CAPTURE_MAX_BYTES);
    return {
      reqLen: flow.reqLen ?? flow.reqBody.length,
      respLen: flow.respLen ?? flow.respBody.length,
      reqTruncated: (flow.reqLen ?? flow.reqBody.length) > reqCaptured.length,
      respTruncated: (flow.respLen ?? flow.respBody.length) > respCaptured.length,
      reqPreview: bodyPreview(reqCaptured, flow.contentType),
      respPreview: bodyPreview(respCaptured, flow.contentType),
      reqInline: flow.reqBody.length <= TRAFFIC_BODY_INLINE_MAX_BYTES ? flow.reqBody : null,
      respInline: flow.respBody.length <= TRAFFIC_BODY_INLINE_MAX_BYTES ? flow.respBody : null,
    };
  }

  private prepareBodies(db: NodeSqlite.DatabaseSync, flow: TrafficFlow) {
    const reqBlob = this.spill(db, flow.reqBody);
    const respBlob = this.spill(db, flow.respBody);
    return { reqBlob, respBlob };
  }

  private spill(db: NodeSqlite.DatabaseSync, body: Buffer): string | null {
    if (body.length <= TRAFFIC_BODY_INLINE_MAX_BYTES) return null;
    const hash = sha256(body);
    const path = NodePath.join(this.blobsDir, hash);
    if (!NodeFS.existsSync(path)) {
      const temporary = `${path}.${process.pid}.part`;
      NodeFS.writeFileSync(temporary, body);
      NodeFS.renameSync(temporary, path);
    }
    db.prepare(
      `INSERT INTO traffic_blobs (hash, path, size, refs, created_at)
       VALUES (?, ?, ?, 1, ?)
       ON CONFLICT(hash) DO UPDATE SET refs = refs + 1`,
    ).run(hash, path, body.length, Date.now());
    return hash;
  }
}
