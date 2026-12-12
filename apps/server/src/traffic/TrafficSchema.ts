/**
 * Schema and storage constants shared by the proxy worker (writes) and the main-thread store
 * (reads). Traffic lives in its own SQLite file so capture never competes with orchestration writes.
 */

export const TRAFFIC_BODY_INLINE_MAX_BYTES = 256 * 1024;
/** The proxy keeps at most this much of one side of an exchange; the true length is still recorded. */
export const TRAFFIC_BODY_CAPTURE_MAX_BYTES = 4 * 1024 * 1024;
const TRAFFIC_PREVIEW_MAX_CHARS = 8 * 1024;

export const TRAFFIC_PRAGMAS = [
  "PRAGMA journal_mode = WAL",
  "PRAGMA synchronous = NORMAL",
  "PRAGMA foreign_keys = ON",
  "PRAGMA busy_timeout = 5000",
  "PRAGMA temp_store = MEMORY",
] as const;

const TRAFFIC_TABLES = [
  `CREATE TABLE IF NOT EXISTS traffic_exchanges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    host TEXT NOT NULL,
    port INTEGER NOT NULL,
    scheme TEXT NOT NULL CHECK (scheme IN ('http', 'https')),
    method TEXT NOT NULL,
    url TEXT NOT NULL,
    url_template TEXT NOT NULL,
    status INTEGER NOT NULL DEFAULT 0,
    content_type TEXT NOT NULL DEFAULT '',
    req_len INTEGER NOT NULL DEFAULT 0,
    resp_len INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    thread_id TEXT,
    assessment_id TEXT,
    error TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_traffic_exchanges_host ON traffic_exchanges(host, ts DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_traffic_exchanges_ts ON traffic_exchanges(ts DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_traffic_exchanges_status ON traffic_exchanges(status, ts DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_traffic_exchanges_thread
    ON traffic_exchanges(thread_id, ts DESC) WHERE thread_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS traffic_bodies (
    exchange_id INTEGER PRIMARY KEY REFERENCES traffic_exchanges(id) ON DELETE CASCADE,
    req_head TEXT NOT NULL DEFAULT '',
    resp_head TEXT NOT NULL DEFAULT '',
    req_body BLOB,
    resp_body BLOB,
    req_blob TEXT,
    resp_blob TEXT,
    req_preview TEXT NOT NULL DEFAULT '',
    resp_preview TEXT NOT NULL DEFAULT '',
    req_body_len INTEGER NOT NULL DEFAULT 0,
    resp_body_len INTEGER NOT NULL DEFAULT 0,
    req_body_truncated INTEGER NOT NULL DEFAULT 0,
    resp_body_truncated INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS traffic_blobs (
    hash TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    size INTEGER NOT NULL,
    refs INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_traffic_blobs_refs ON traffic_blobs(refs)`,
] as const;

const FTS_TABLE = `CREATE VIRTUAL TABLE IF NOT EXISTS traffic_fts USING fts5(
  host,
  url,
  req_head,
  resp_head,
  req_preview,
  resp_preview,
  tokenize = 'trigram'
)`;

/** Trigram FTS is optional: older SQLite builds and bundled drivers may not ship it. */
export const trafficFtsTable = FTS_TABLE;

export const trafficTableStatements = (fts: boolean): ReadonlyArray<string> =>
  fts ? [...TRAFFIC_TABLES, FTS_TABLE] : [...TRAFFIC_TABLES];

const TEXTUAL_CONTENT_TYPE =
  /^(?:text\/|application\/(?:json|xml|xhtml|javascript|graphql|form|yaml|problem\+json)|application\/x-www-form-urlencoded)/i;

const isTextualContentType = (contentType: string): boolean =>
  TEXTUAL_CONTENT_TYPE.test(contentType.trim());

const BINARY_PREVIEW_PREFIX = "base64:";

/**
 * A bounded, human-readable preview. Large binary bodies stay decodable in the viewer through the
 * range endpoint; the preview is only for list/detail display and FTS.
 */
export const bodyPreview = (body: Buffer, contentType: string): string => {
  if (body.length === 0) return "";
  if (isTextualContentType(contentType)) {
    return body
      .subarray(0, TRAFFIC_PREVIEW_MAX_CHARS * 4)
      .toString("utf8")
      .slice(0, TRAFFIC_PREVIEW_MAX_CHARS);
  }
  return `${BINARY_PREVIEW_PREFIX}${body.subarray(0, 512).toString("base64")}`;
};
