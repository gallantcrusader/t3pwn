// oxlint-disable effecttsgo/node-builtin-import -- the evidence service hashes frozen bodies with Node's crypto.
import * as NodeCrypto from "node:crypto";

import {
  FindingError,
  FindingId,
  type FindingKey,
  type FindingTrafficBindInput,
  type FindingTrafficBinding,
  type FindingTrafficRemoveInput,
} from "@t3tools/contracts/finding";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  TrafficError,
  TrafficEvidenceSnapshot,
  TrafficExchangeId,
  type TrafficSnapshotBodyInput,
  TrafficSnapshotId,
} from "@t3tools/contracts/traffic";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { TrafficStore } from "./TrafficStore.ts";

export interface TrafficEvidenceServiceShape {
  /** Freezes an exchange into an immutable snapshot; repeating an exchange reuses it. */
  readonly snapshot: (
    exchangeId: TrafficExchangeId,
  ) => Effect.Effect<TrafficEvidenceSnapshot, TrafficError>;
  readonly listForFinding: (
    input: FindingKey,
  ) => Effect.Effect<ReadonlyArray<FindingTrafficBinding>, FindingError>;
  readonly bind: (
    input: FindingTrafficBindInput,
  ) => Effect.Effect<FindingTrafficBinding, FindingError | TrafficError>;
  readonly remove: (input: FindingTrafficRemoveInput) => Effect.Effect<void, FindingError>;
  /** Binds exchanges to a finding that was just created. */
  readonly bindRefs: (
    projectId: ProjectId,
    findingId: FindingId,
    exchangeIds: ReadonlyArray<TrafficExchangeId>,
  ) => Effect.Effect<void, FindingError | TrafficError>;
  readonly body: (
    input: TrafficSnapshotBodyInput,
  ) => Effect.Effect<
    { dataBase64: string; total: number; nextOffset: number | null },
    TrafficError
  >;
}

export class TrafficEvidenceService extends Context.Service<
  TrafficEvidenceService,
  TrafficEvidenceServiceShape
>()("t3/traffic/TrafficEvidenceService") {}

interface SnapshotRow {
  readonly id: string;
  readonly sourceTrafficId: number;
  readonly capturedAt: number;
  readonly url: string;
  readonly method: string;
  readonly status: number;
  readonly contentType: string;
  readonly reqHead: string;
  readonly respHead: string;
  readonly reqHash: string;
  readonly respHash: string;
  readonly reqLen: number;
  readonly respLen: number;
  readonly reqBodyPreview: string;
  readonly respBodyPreview: string;
  readonly reqBodyLen: number;
  readonly respBodyLen: number;
  readonly reqBodyTruncated: number;
  readonly respBodyTruncated: number;
  readonly createdAt: string;
}

interface BindingRow {
  readonly id: string;
  readonly findingId: string;
  readonly snapshotId: string;
  readonly role: FindingTrafficBinding["role"];
  readonly note: string;
  readonly position: number;
  readonly createdAt: string;
}

const decodeSnapshot = Schema.decodeUnknownEffect(TrafficEvidenceSnapshot);
const decodeBinding = Schema.decodeUnknownEffect(
  Schema.Struct({
    id: Schema.String,
    findingId: FindingId,
    snapshotId: TrafficSnapshotId,
    role: Schema.Literals(["request", "response", "supporting", "exploit", "verification"]),
    note: Schema.String,
    position: Schema.Int,
    createdAt: Schema.String,
  }),
);
const isFindingError = Schema.is(FindingError);
const isTrafficError = Schema.is(TrafficError);

const findingStorageError = (cause: unknown) =>
  isFindingError(cause) ? cause : new FindingError({ reason: "storage", cause });
const trafficStorageError = (cause: unknown) =>
  isTrafficError(cause) ? cause : new TrafficError({ reason: "storage", cause });

const toSnapshot = (row: SnapshotRow): Effect.Effect<TrafficEvidenceSnapshot, TrafficError> =>
  decodeSnapshot({
    ...row,
    reqBodyTruncated: row.reqBodyTruncated !== 0,
    respBodyTruncated: row.respBodyTruncated !== 0,
  }).pipe(Effect.mapError(trafficStorageError));

const toBinding = (
  row: BindingRow,
  snapshot: TrafficEvidenceSnapshot,
): Effect.Effect<FindingTrafficBinding, FindingError> =>
  decodeBinding(row).pipe(
    Effect.map((decoded) => ({ ...decoded, snapshot })),
    Effect.mapError(findingStorageError),
  );

const sha256 = (body: Buffer): string => NodeCrypto.createHash("sha256").update(body).digest("hex");

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* TrafficStore;
  const random = yield* SecureRandom.SecureRandom;

  const assertFinding = Effect.fn("TrafficEvidenceService.assertFinding")(function* (
    input: FindingKey,
  ) {
    const rows = yield* sql<{ readonly id: string }>`
      SELECT id FROM project_findings WHERE id = ${input.id} AND project_id = ${input.projectId}
    `;
    if (rows.length === 0) return yield* new FindingError({ reason: "not-found" });
  });

  const readAllBody = Effect.fn("TrafficEvidenceService.readAllBody")(function* (
    id: TrafficExchangeId,
    side: "request" | "response",
  ) {
    const chunks: Array<Buffer> = [];
    let offset = 0;
    for (;;) {
      const result = yield* store.body({ id, side, offset, length: 1_048_576 });
      chunks.push(Buffer.from(result.dataBase64, "base64"));
      if (result.nextOffset === null || result.nextOffset === offset) break;
      offset = result.nextOffset;
    }
    return Buffer.concat(chunks);
  });

  const snapshotRows = (where: "id" | "sourceTrafficId", value: string | number) =>
    sql<SnapshotRow>`
      SELECT id, source_traffic_id AS "sourceTrafficId", captured_at AS "capturedAt",
        url, method, status, content_type AS "contentType", req_head AS "reqHead",
        resp_head AS "respHead", req_hash AS "reqHash", resp_hash AS "respHash",
        req_len AS "reqLen", resp_len AS "respLen", req_preview AS "reqBodyPreview",
        resp_preview AS "respBodyPreview", req_len AS "reqBodyLen",
        resp_len AS "respBodyLen", req_body_truncated AS "reqBodyTruncated",
        resp_body_truncated AS "respBodyTruncated", created_at AS "createdAt"
      FROM traffic_evidence_snapshots
      WHERE ${where === "id" ? sql`id = ${value}` : sql`source_traffic_id = ${value}`}
    `;

  const snapshotUnsafe = Effect.fn("TrafficEvidenceService.snapshot")(function* (
    exchangeId: TrafficExchangeId,
  ) {
    const existing = yield* snapshotRows("sourceTrafficId", exchangeId);
    if (existing.length > 0) return yield* toSnapshot(existing[0]!);

    const detail = yield* store.get({ id: exchangeId });
    const reqBody = yield* readAllBody(exchangeId, "request");
    const respBody = yield* readAllBody(exchangeId, "response");
    const id = yield* random.uuidV4();
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO traffic_evidence_snapshots (
        id, source_traffic_id, captured_at, url, method, status, content_type,
        req_head, resp_head, req_hash, resp_hash, req_len, resp_len,
        req_body, resp_body, req_preview, resp_preview,
        req_body_truncated, resp_body_truncated, created_at
      ) VALUES (
        ${id}, ${exchangeId}, ${detail.ts}, ${detail.url}, ${detail.method}, ${detail.status},
        ${detail.contentType}, ${detail.reqHead}, ${detail.respHead}, ${sha256(reqBody)},
        ${sha256(respBody)}, ${detail.reqLen}, ${detail.respLen}, ${reqBody}, ${respBody},
        ${detail.reqBodyPreview}, ${detail.respBodyPreview},
        ${detail.reqBodyTruncated ? 1 : 0}, ${detail.respBodyTruncated ? 1 : 0}, ${createdAt}
      )
      ON CONFLICT(source_traffic_id) DO NOTHING
    `;
    const rows = yield* snapshotRows("sourceTrafficId", exchangeId);
    return yield* toSnapshot(rows[0]!);
  });

  const snapshot = (exchangeId: TrafficExchangeId) =>
    snapshotUnsafe(exchangeId).pipe(Effect.mapError(trafficStorageError));

  const bindingRowsFor = (findingId: string) =>
    sql<BindingRow>`
      SELECT id, finding_id AS "findingId", snapshot_id AS "snapshotId", role, note,
        position, created_at AS "createdAt"
      FROM finding_traffic_bindings WHERE finding_id = ${findingId}
      ORDER BY position ASC, created_at ASC
    `;

  const snapshotForBindingUnsafe = Effect.fn("TrafficEvidenceService.snapshotForBinding")(
    function* (snapshotId: string) {
      const rows = yield* snapshotRows("id", snapshotId);
      const row = rows[0];
      if (row === undefined) return yield* new FindingError({ reason: "storage" });
      return yield* toSnapshot(row);
    },
  );
  const snapshotForBinding = (snapshotId: string) =>
    snapshotForBindingUnsafe(snapshotId).pipe(Effect.mapError(findingStorageError));

  const loadBindings = (
    findingId: FindingId,
  ): Effect.Effect<ReadonlyArray<FindingTrafficBinding>, FindingError> =>
    bindingRowsFor(findingId).pipe(
      Effect.mapError(findingStorageError),
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) =>
          snapshotForBinding(row.snapshotId).pipe(
            Effect.flatMap((snapshotValue) => toBinding(row, snapshotValue)),
          ),
        ),
      ),
    );

  const listForFindingUnsafe = Effect.fn("TrafficEvidenceService.listForFinding")(function* (
    input: FindingKey,
  ) {
    yield* assertFinding(input);
    return yield* loadBindings(input.id);
  });
  const listForFinding = (input: FindingKey) =>
    listForFindingUnsafe(input).pipe(Effect.mapError(findingStorageError));

  const bindUnsafe = Effect.fn("TrafficEvidenceService.bind")(function* (
    input: FindingTrafficBindInput,
  ) {
    yield* assertFinding(input);
    const snapshotValue = yield* snapshot(input.exchangeId);
    const next = yield* sql<{ readonly nextPosition: number }>`
      SELECT COALESCE(MAX(position), 0) + 1 AS "nextPosition"
      FROM finding_traffic_bindings WHERE finding_id = ${input.id}
    `;
    const id = yield* random.uuidV4();
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO finding_traffic_bindings
        (id, finding_id, snapshot_id, role, note, position, created_at)
      VALUES (${id}, ${input.id}, ${snapshotValue.id}, ${input.role ?? "supporting"},
        ${input.note ?? ""}, ${next[0]?.nextPosition ?? 1}, ${createdAt})
      ON CONFLICT(finding_id, snapshot_id) DO NOTHING
    `;
    const rows = yield* bindingRowsFor(input.id);
    const binding = rows.find((row) => row.snapshotId === snapshotValue.id);
    if (binding === undefined) return yield* new FindingError({ reason: "storage" });
    return yield* toBinding(binding, snapshotValue);
  });

  const bind = (input: FindingTrafficBindInput) =>
    bindUnsafe(input).pipe(
      Effect.mapError((cause) =>
        isFindingError(cause) || isTrafficError(cause) ? cause : findingStorageError(cause),
      ),
    );

  const removeUnsafe = Effect.fn("TrafficEvidenceService.remove")(function* (
    input: FindingTrafficRemoveInput,
  ) {
    yield* assertFinding(input);
    const removed = yield* sql<{ readonly id: string }>`
      DELETE FROM finding_traffic_bindings WHERE id = ${input.bindingId} AND finding_id = ${input.id}
      RETURNING id
    `;
    if (removed.length === 0) return yield* new FindingError({ reason: "not-found" });
  });
  const remove = (input: FindingTrafficRemoveInput) =>
    removeUnsafe(input).pipe(Effect.mapError(findingStorageError));

  const bindRefs = Effect.fn("TrafficEvidenceService.bindRefs")(function* (
    projectId: ProjectId,
    findingId: FindingId,
    exchangeIds: ReadonlyArray<TrafficExchangeId>,
  ) {
    for (const exchangeId of exchangeIds) {
      yield* bind({ projectId, id: findingId, exchangeId });
    }
  });

  const bodyUnsafe = Effect.fn("TrafficEvidenceService.body")(function* (
    input: TrafficSnapshotBodyInput,
  ) {
    const rows = yield* sql<{ readonly body: Uint8Array | null }>`
      SELECT ${input.side === "request" ? sql`req_body` : sql`resp_body`} AS body
      FROM traffic_evidence_snapshots WHERE id = ${input.snapshotId}
    `;
    if (rows.length === 0) return yield* new TrafficError({ reason: "not-found" });
    const data = rows[0]!.body === null ? Buffer.alloc(0) : Buffer.from(rows[0]!.body);
    const offset = Math.min(input.offset ?? 0, data.length);
    const length = input.length ?? 1_048_576;
    const slice = data.subarray(offset, offset + length);
    return {
      dataBase64: slice.toString("base64"),
      total: data.length,
      nextOffset: offset + slice.length < data.length ? offset + slice.length : null,
    };
  });
  const body = (input: TrafficSnapshotBodyInput) =>
    bodyUnsafe(input).pipe(Effect.mapError(trafficStorageError));

  return TrafficEvidenceService.of({
    snapshot,
    listForFinding,
    bind,
    remove,
    bindRefs,
    body,
  });
});

export const layer: Layer.Layer<
  TrafficEvidenceService,
  never,
  SqlClient.SqlClient | TrafficStore | SecureRandom.SecureRandom
> = Layer.effect(TrafficEvidenceService, make);
