// oxlint-disable-next-line effecttsgo/node-builtin-import -- a synchronous HMAC over the body; no key lifecycle.
import * as NodeCrypto from "node:crypto";

import {
  NOTIFICATION_MASKED_SECRET,
  NotificationChannelId,
  NotificationChannelUpsertInput,
  NotificationError,
  NotificationEventSnapshot,
  NotificationEventSummary,
  NotificationFilters,
  type NotificationDeliveryId,
  type NotificationEventId,
  type NotificationChannel,
  type NotificationChannelKey,
  type NotificationChannelListInput,
  type NotificationChannelListResult,
  type NotificationChannelTestResult,
  type NotificationDeliveryListInput,
  type NotificationDeliveryListResult,
  type NotificationDeliveryResendInput,
  type NotificationDeliverySummary,
  type NotificationEventListInput,
  type NotificationEventListResult,
} from "@t3tools/contracts/notification";
import { type FindingSeverity } from "@t3tools/contracts/finding";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as NotificationTransport from "./NotificationTransport.ts";

export interface DispatchResult {
  readonly sent: number;
  readonly retried: number;
  readonly failed: number;
  readonly skipped: number;
}

export class NotificationService extends Context.Service<
  NotificationService,
  {
    /** Creates a delivery per enabled matching channel. Each event fans out once. */
    readonly fanOut: (eventId: NotificationEventId) => Effect.Effect<number, NotificationError>;
    readonly fanOutPending: Effect.Effect<number, NotificationError>;
    /** Claims due deliveries under a lease and sends them. Never runs concurrently with itself. */
    readonly dispatchDue: Effect.Effect<DispatchResult, NotificationError>;
    /** Fans out and dispatches on an interval until the scope closes. */
    readonly start: (options?: {
      readonly intervalMs?: number;
    }) => Effect.Effect<void, never, Scope.Scope>;
    readonly listChannels: (
      input: NotificationChannelListInput,
    ) => Effect.Effect<NotificationChannelListResult, NotificationError>;
    readonly upsertChannel: (
      input: NotificationChannelUpsertInput,
    ) => Effect.Effect<NotificationChannel, NotificationError>;
    readonly deleteChannel: (
      input: NotificationChannelKey,
    ) => Effect.Effect<void, NotificationError>;
    /** Sends a test message straight away; records no delivery. */
    readonly testChannel: (
      input: NotificationChannelKey,
    ) => Effect.Effect<NotificationChannelTestResult, NotificationError>;
    readonly listEvents: (
      input: NotificationEventListInput,
    ) => Effect.Effect<NotificationEventListResult, NotificationError>;
    readonly listDeliveries: (
      input: NotificationDeliveryListInput,
    ) => Effect.Effect<NotificationDeliveryListResult, NotificationError>;
    readonly resendDelivery: (
      input: NotificationDeliveryResendInput,
    ) => Effect.Effect<NotificationDeliverySummary, NotificationError>;
  }
>()("t3/notifications/NotificationService") {}

export const MAX_ATTEMPTS = 5;
const LEASE_MS = 60_000;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 60 * 60_000;
const CLAIM_BATCH = 25;
const SEND_CONCURRENCY = 4;
const DEFAULT_RATE_PER_MINUTE = 60;
const MAX_BURST = 10;
const FAN_OUT_BATCH = 100;
const ERROR_LIMIT = 500;

export const backoffMs = (attempts: number): number =>
  Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.max(0, attempts - 1));

const secretName = (id: string) => `notification-channel-${id}`;

const StoredWebhookConfig = Schema.Struct({
  kind: Schema.Literal("webhook"),
  url: Schema.String,
  allowLocal: Schema.optional(Schema.Boolean),
  ratePerMinute: Schema.optional(Schema.Int),
  hasSecret: Schema.optional(Schema.Boolean),
});
const StoredBotConfig = Schema.Struct({
  kind: Schema.Literals(["dingtalk", "feishu", "wecom"]),
  url: Schema.String,
  ratePerMinute: Schema.optional(Schema.Int),
  hasSecret: Schema.optional(Schema.Boolean),
});
const StoredTelegramConfig = Schema.Struct({
  kind: Schema.Literal("telegram"),
  chatId: Schema.String,
  baseUrl: Schema.optional(Schema.String),
  ratePerMinute: Schema.optional(Schema.Int),
  hasSecret: Schema.optional(Schema.Boolean),
});
const StoredChannelConfig = Schema.Union([
  StoredWebhookConfig,
  StoredBotConfig,
  StoredTelegramConfig,
]);
type StoredChannelConfig = typeof StoredChannelConfig.Type;
const decodeStoredConfig = Schema.decodeUnknownOption(Schema.fromJsonString(StoredChannelConfig));
const destinationOf = (config: StoredChannelConfig): string =>
  config.kind === "telegram" ? `${config.chatId}|${config.baseUrl ?? ""}` : config.url;
const decodeFiltersJson = Schema.decodeUnknownOption(Schema.fromJsonString(NotificationFilters));
const decodeSnapshotJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(NotificationEventSnapshot),
);
const decodeUpsert = Schema.decodeUnknownEffect(NotificationChannelUpsertInput);
const encodeStoredConfig = Schema.encodeEffect(Schema.fromJsonString(StoredChannelConfig));
const encodeFilters = Schema.encodeEffect(Schema.fromJsonString(NotificationFilters));
const encodeDeliveryBody = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      deliveryId: Schema.String,
      event: NotificationEventSummary,
    }),
  ),
);
const encodeTestBody = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ type: Schema.String, channelId: Schema.String, sentAt: Schema.String }),
  ),
);

const isNotificationError = Schema.is(NotificationError);
const storageError = (cause: unknown) =>
  isNotificationError(cause) ? cause : new NotificationError({ reason: "storage", cause });

/** Malformed filters read as no filter, so a bad row never silently drops a critical finding. */
const parseFilters = (json: string): NotificationFilters =>
  Option.getOrElse(decodeFiltersJson(json), () => ({}));

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

const EMPTY_SNAPSHOT: NotificationEventSnapshot = {
  title: "",
  severity: null,
  status: null,
  assetIds: [],
};

const matchesFilters = (
  filters: NotificationFilters,
  event: Pick<NotificationEventSummary, "type" | "severity" | "assessmentId" | "snapshot">,
): boolean => {
  const { snapshot } = event;
  if (event.type === "finding.status_changed") {
    const change =
      snapshot.transition === undefined || snapshot.transition === "status"
        ? snapshot.status
        : snapshot.transition;
    if (change === null || !(filters.statusChanges ?? []).includes(change)) return false;
  }
  if (
    filters.minSeverity !== undefined &&
    event.severity !== null &&
    SEVERITY_RANK[event.severity] < SEVERITY_RANK[filters.minSeverity]
  )
    return false;
  const assessments = filters.assessmentIds ?? [];
  if (
    assessments.length > 0 &&
    (event.assessmentId === null || !assessments.includes(event.assessmentId))
  )
    return false;
  const assets = filters.assetIds ?? [];
  if (assets.length > 0 && !snapshot.assetIds.some((id) => assets.includes(id))) return false;
  const subject = (snapshot.vulnClass ?? snapshot.title).toLowerCase();
  const include = filters.vulnClassInclude ?? [];
  if (include.length > 0 && !include.some((term) => subject.includes(term.toLowerCase())))
    return false;
  if ((filters.vulnClassExclude ?? []).some((term) => subject.includes(term.toLowerCase())))
    return false;
  return true;
};

/** Keeps only a URL's origin (webhook paths often carry tokens) and strips known secrets. */
const redactError = (message: string, secrets: ReadonlyArray<string> = []): string => {
  let out = message.replace(/\b[a-z][a-z\d+.-]*:\/\/[^\s"'<>]+/gi, (match) => {
    try {
      const url = new URL(match);
      return `${url.protocol}//${url.host}/…`;
    } catch {
      return "[url]";
    }
  });
  for (const secret of secrets) {
    if (secret.length >= 4) out = out.split(secret).join("[redacted]");
  }
  return out.length > ERROR_LIMIT ? `${out.slice(0, ERROR_LIMIT - 1)}…` : out;
};

interface ChannelRow {
  readonly id: NotificationChannelId;
  readonly projectId: ProjectId | null;
  readonly kind: NotificationChannel["kind"];
  readonly name: string;
  readonly enabled: number;
  readonly configJson: string;
  readonly filtersJson: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface EventRow {
  readonly id: NotificationEventId;
  readonly projectId: ProjectId;
  readonly assessmentId: NotificationEventSummary["assessmentId"];
  readonly findingId: NotificationEventSummary["findingId"];
  readonly type: NotificationEventSummary["type"];
  readonly severity: FindingSeverity | null;
  readonly snapshotJson: string;
  readonly createdAt: string;
}

const toEvent = ({ snapshotJson, ...row }: EventRow): NotificationEventSummary => ({
  ...row,
  snapshot: Option.getOrElse(decodeSnapshotJson(snapshotJson), () => EMPTY_SNAPSHOT),
});

const toChannel = (row: ChannelRow): NotificationChannel | null => {
  const stored = decodeStoredConfig(row.configJson);
  if (Option.isNone(stored)) return null;
  const { hasSecret, ...config } = stored.value;
  return {
    id: row.id,
    projectId: row.projectId,
    kind: row.kind,
    name: row.name,
    enabled: row.enabled === 1,
    config: hasSecret === true ? { ...config, secret: NOTIFICATION_MASKED_SECRET } : config,
    filters: parseFilters(row.filtersJson),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

type SendOutcome =
  | { readonly _tag: "sent" }
  | { readonly _tag: "retry"; readonly error: string }
  | { readonly _tag: "failed"; readonly error: string }
  | { readonly _tag: "skipped"; readonly error: string };

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const transport = yield* NotificationTransport.NotificationTransport;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const tickLock = yield* Semaphore.make(1);
  const buckets = new Map<string, { tokens: number; at: number }>();

  const isoAt = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
  const now = Effect.map(Clock.currentTimeMillis, (ms) => ({ ms, iso: isoAt(ms) }));

  /** A per-channel token bucket. A delivery without a token waits and spends no attempt. */
  const takeToken = (channelId: string, ratePerMinute: number, nowMs: number): boolean => {
    const burst = Math.max(1, Math.min(MAX_BURST, ratePerMinute));
    const bucket = buckets.get(channelId) ?? { tokens: burst, at: nowMs };
    const tokens = Math.min(burst, bucket.tokens + ((nowMs - bucket.at) * ratePerMinute) / 60_000);
    if (tokens < 1) {
      buckets.set(channelId, { tokens, at: nowMs });
      return false;
    }
    buckets.set(channelId, { tokens: tokens - 1, at: nowMs });
    return true;
  };

  const readSecret = (id: string) =>
    secrets
      .get(secretName(id))
      .pipe(Effect.map(Option.map((bytes) => new TextDecoder().decode(bytes))));

  const channelColumns = sql`id, project_id AS "projectId", kind, name, enabled,
    config_json AS "configJson", filters_json AS "filtersJson",
    created_at AS "createdAt", updated_at AS "updatedAt"`;
  const readChannelRow = Effect.fn("NotificationService.readChannelRow")(function* (id: string) {
    const rows = yield* sql<ChannelRow>`SELECT ${channelColumns} FROM notification_channels
      WHERE id = ${id}`;
    return rows[0];
  });

  const fanOutUnlocked = Effect.fn("NotificationService.fanOut")(
    function* (eventId: NotificationEventId) {
      const rows = yield* sql<EventRow & { readonly fannedOutAt: string | null }>`
        SELECT id, project_id AS "projectId", assessment_id AS "assessmentId",
          finding_id AS "findingId", type, severity, snapshot_json AS "snapshotJson",
          created_at AS "createdAt", fanned_out_at AS "fannedOutAt"
        FROM notification_events WHERE id = ${eventId}`;
      const row = rows[0];
      if (row === undefined) return yield* new NotificationError({ reason: "not-found" });
      if (row.fannedOutAt !== null) return 0;
      const event = toEvent(row);
      const channels = yield* sql<ChannelRow>`SELECT ${channelColumns} FROM notification_channels
        WHERE enabled = 1 AND (project_id IS NULL OR project_id = ${event.projectId})`;
      const { iso } = yield* now;
      let created = 0;
      for (const channel of channels) {
        if (!matchesFilters(parseFilters(channel.filtersJson), event)) continue;
        const id = yield* random.uuidV4();
        const inserted = yield* sql`INSERT INTO notification_deliveries
          (id, event_id, channel_id, status, attempts, next_attempt_at, created_at, updated_at)
          VALUES (${id}, ${event.id}, ${channel.id}, 'pending', 0, ${iso}, ${iso}, ${iso})
          ON CONFLICT (event_id, channel_id) DO NOTHING RETURNING id`;
        created += inserted.length;
      }
      yield* sql`UPDATE notification_events SET fanned_out_at = ${iso} WHERE id = ${event.id}`;
      return created;
    },
    sql.withTransaction,
    Effect.mapError(storageError),
  );

  const fanOutPendingUnlocked = Effect.gen(function* () {
    const pending = yield* sql<{ readonly id: NotificationEventId }>`
      SELECT id FROM notification_events WHERE fanned_out_at IS NULL
      ORDER BY created_at, id LIMIT ${FAN_OUT_BATCH}`;
    let created = 0;
    for (const { id } of pending) created += yield* fanOutUnlocked(id);
    return created;
  }).pipe(Effect.mapError(storageError));

  const deliver = Effect.fn("NotificationService.deliver")(function* (claim: {
    readonly id: NotificationDeliveryId;
    readonly channel: ChannelRow;
    readonly config: StoredChannelConfig;
    readonly eventId: NotificationEventId;
  }) {
    const rows = yield* sql<EventRow>`SELECT id, project_id AS "projectId",
        assessment_id AS "assessmentId", finding_id AS "findingId", type, severity,
        snapshot_json AS "snapshotJson", created_at AS "createdAt"
      FROM notification_events WHERE id = ${claim.eventId}`;
    if (rows[0] === undefined)
      return { _tag: "skipped", error: "The event no longer exists." } satisfies SendOutcome;
    const event = toEvent(rows[0]);
    const secret = claim.config.hasSecret === true ? yield* readSecret(claim.channel.id) : null;
    if (secret !== null && Option.isNone(secret))
      return {
        _tag: "failed",
        error: "The channel's secret is missing; enter it again.",
      } satisfies SendOutcome;
    const body = yield* encodeDeliveryBody({ type: event.type, deliveryId: claim.id, event });
    return yield* post(claim.config, body, event.type, claim.id, secret);
  });

  const post = (
    config: StoredChannelConfig,
    body: string,
    eventType: string,
    deliveryId: string,
    secret: Option.Option<string> | null,
  ): Effect.Effect<SendOutcome & { readonly httpStatus?: number }> => {
    const secretValue = secret !== null && Option.isSome(secret) ? secret.value : null;
    if (config.kind === "telegram" && (secretValue === null || secretValue === "")) {
      return Effect.succeed({
        _tag: "failed",
        error: "The Telegram bot token is missing; enter it again.",
      });
    }
    const headers: Record<string, string> = {
      "user-agent": "T3Code-Notifications/1",
      "x-t3-event": eventType,
      "x-t3-delivery": deliveryId,
    };
    let url: string;
    let payload: string;
    if (config.kind === "webhook") {
      url = config.url;
      payload = body;
      if (secretValue !== null) {
        headers["x-t3-signature"] =
          `sha256=${NodeCrypto.createHmac("sha256", secretValue).update(body).digest("hex")}`;
      }
    } else if (config.kind === "telegram") {
      url = `${(config.baseUrl ?? "https://api.telegram.org").replace(/\/$/, "")}/bot${secretValue ?? ""}/sendMessage`;
      payload = JSON.stringify({ chat_id: config.chatId, text: body });
      headers["content-type"] = "application/json";
    } else {
      url = config.url;
      payload =
        config.kind === "feishu"
          ? JSON.stringify({ msg_type: "text", content: { text: body } })
          : JSON.stringify({ msgtype: "text", text: { content: body } });
      headers["content-type"] = "application/json";
    }
    const redactTargets =
      config.kind === "telegram"
        ? [url, ...(secretValue === null ? [] : [secretValue])]
        : [url, ...(secretValue === null ? [] : [secretValue])];
    const redact = (message: string) => redactError(message, redactTargets);
    const allowLocal = config.kind === "webhook" && config.allowLocal === true;
    return transport.post({ url, body: payload, headers, allowLocal }).pipe(
      Effect.map(({ status }): SendOutcome & { readonly httpStatus: number } => {
        if (status >= 200 && status < 300) return { _tag: "sent", httpStatus: status };
        const error = `The receiver answered HTTP ${status}.`;
        // Redirects and client errors will not change on a retry; throttling and outages may.
        return status === 408 || status === 429 || status >= 500
          ? { _tag: "retry", error, httpStatus: status }
          : { _tag: "failed", error, httpStatus: status };
      }),
      Effect.catch((error) =>
        Effect.succeed<SendOutcome>(
          error.kind === "rejected"
            ? { _tag: "failed", error: redact(error.message) }
            : { _tag: "retry", error: redact(error.message) },
        ),
      ),
    );
  };

  const settle = Effect.fn("NotificationService.settle")(function* (
    id: NotificationDeliveryId,
    attempts: number,
    outcome: SendOutcome,
  ) {
    const { ms, iso } = yield* now;
    switch (outcome._tag) {
      case "sent":
        yield* sql`UPDATE notification_deliveries SET status = 'sent', lease_until = NULL,
          last_error = NULL, updated_at = ${iso} WHERE id = ${id} AND status = 'sending'`;
        return;
      case "retry":
        if (attempts < MAX_ATTEMPTS) {
          yield* sql`UPDATE notification_deliveries SET status = 'pending', lease_until = NULL,
            next_attempt_at = ${isoAt(ms + backoffMs(attempts))}, last_error = ${outcome.error},
            updated_at = ${iso} WHERE id = ${id} AND status = 'sending'`;
          return;
        }
        yield* sql`UPDATE notification_deliveries SET status = 'failed', lease_until = NULL,
          last_error = ${outcome.error}, updated_at = ${iso} WHERE id = ${id} AND status = 'sending'`;
        return;
      case "failed":
      case "skipped":
        yield* sql`UPDATE notification_deliveries SET status = ${outcome._tag}, lease_until = NULL,
          last_error = ${outcome.error}, updated_at = ${iso} WHERE id = ${id} AND status = 'sending'`;
        return;
    }
  });

  const dispatchDueUnlocked = Effect.gen(function* () {
    const { ms, iso } = yield* now;
    // A sender that died mid-send leaves its lease to expire; the last allowed attempt fails then.
    yield* sql`UPDATE notification_deliveries SET status = 'failed', lease_until = NULL,
      last_error = COALESCE(last_error, 'The delivery did not finish before its lease expired.'),
      updated_at = ${iso}
      WHERE status = 'sending' AND next_attempt_at <= ${iso} AND attempts >= ${MAX_ATTEMPTS}`;
    // A sending row's next_attempt_at is its lease end, so one condition finds both new work
    // and expired leases.
    const candidates = yield* sql<{
      readonly id: NotificationDeliveryId;
      readonly channelId: NotificationChannelId;
      readonly eventId: NotificationEventId;
    }>`SELECT id, channel_id AS "channelId", event_id AS "eventId"
      FROM notification_deliveries
      WHERE status IN ('pending', 'sending') AND next_attempt_at <= ${iso}
      ORDER BY next_attempt_at, id LIMIT ${CLAIM_BATCH}`;
    const channels = new Map<string, ChannelRow | undefined>();
    const claims: Array<{
      readonly id: NotificationDeliveryId;
      readonly attempts: number;
      readonly channel: ChannelRow;
      readonly eventId: NotificationEventId;
    }> = [];
    const skips: Array<{ readonly id: NotificationDeliveryId; readonly error: string }> = [];
    for (const candidate of candidates) {
      if (!channels.has(candidate.channelId))
        channels.set(candidate.channelId, yield* readChannelRow(candidate.channelId));
      const channel = channels.get(candidate.channelId);
      const config = channel === undefined ? Option.none() : decodeStoredConfig(channel.configJson);
      const rate = Option.match(config, {
        onNone: () => DEFAULT_RATE_PER_MINUTE,
        onSome: (value) => value.ratePerMinute ?? DEFAULT_RATE_PER_MINUTE,
      });
      if (channel !== undefined && Option.isSome(config) && channel.enabled === 1) {
        if (!takeToken(channel.id, rate, ms)) continue;
      }
      const claimed = yield* sql<{ readonly attempts: number }>`
        UPDATE notification_deliveries SET status = 'sending', attempts = attempts + 1,
          lease_until = ${isoAt(ms + LEASE_MS)}, next_attempt_at = ${isoAt(ms + LEASE_MS)},
          updated_at = ${iso}
        WHERE id = ${candidate.id} AND status IN ('pending', 'sending') AND next_attempt_at <= ${iso}
        RETURNING attempts`;
      const attempts = claimed[0]?.attempts;
      if (attempts === undefined) continue;
      if (channel === undefined || Option.isNone(config) || channel.enabled === 0) {
        skips.push({
          id: candidate.id,
          error:
            channel === undefined
              ? "The channel no longer exists."
              : channel.enabled === 0
                ? "The channel is disabled."
                : "The channel's settings could not be read.",
        });
        continue;
      }
      claims.push({ id: candidate.id, attempts, channel, eventId: candidate.eventId });
    }
    for (const skip of skips) yield* settle(skip.id, 0, { _tag: "skipped", error: skip.error });
    const outcomes = yield* Effect.forEach(
      claims,
      (claim) =>
        deliver({
          id: claim.id,
          channel: claim.channel,
          eventId: claim.eventId,
          config: Option.getOrThrow(decodeStoredConfig(claim.channel.configJson)),
        }).pipe(
          Effect.catch((cause) =>
            Effect.succeed<SendOutcome>({
              _tag: "retry",
              error: redactError(String(cause)),
            }),
          ),
          Effect.tap((outcome) => settle(claim.id, claim.attempts, outcome)),
          Effect.map((outcome) =>
            outcome._tag === "retry" && claim.attempts >= MAX_ATTEMPTS ? "failed" : outcome._tag,
          ),
        ),
      { concurrency: SEND_CONCURRENCY },
    );
    const count = (tag: string) => outcomes.filter((outcome) => outcome === tag).length;
    return {
      sent: count("sent"),
      retried: count("retry"),
      failed: count("failed"),
      skipped: count("skipped") + skips.length,
    } satisfies DispatchResult;
  }).pipe(Effect.mapError(storageError));

  const fanOut = (eventId: NotificationEventId) => tickLock.withPermits(1)(fanOutUnlocked(eventId));
  const fanOutPending = tickLock.withPermits(1)(fanOutPendingUnlocked);
  const dispatchDue = tickLock.withPermits(1)(dispatchDueUnlocked);
  const tick = tickLock.withPermits(1)(
    fanOutPendingUnlocked.pipe(Effect.andThen(dispatchDueUnlocked)),
  );

  const start: NotificationService["Service"]["start"] = (options) =>
    tick.pipe(
      Effect.catchCause((cause) => Effect.logWarning("Notification dispatch failed.", cause)),
      Effect.repeat(Schedule.spaced(options?.intervalMs ?? 5_000)),
      Effect.forkScoped,
      Effect.asVoid,
    );

  const requireProject = Effect.fn("NotificationService.requireProject")(function* (id: ProjectId) {
    const rows = yield* sql`SELECT project_id FROM projection_projects
      WHERE project_id = ${id} AND deleted_at IS NULL`;
    if (rows.length === 0) return yield* new NotificationError({ reason: "not-found" });
  });

  const listChannels = Effect.fn("NotificationService.listChannels")(function* (
    input: NotificationChannelListInput,
  ) {
    const projectId = input.projectId ?? null;
    const rows = yield* sql<ChannelRow>`SELECT ${channelColumns} FROM notification_channels
        WHERE ${projectId} IS NULL OR project_id IS NULL OR project_id = ${projectId}
        ORDER BY name, id`;
    return {
      channels: rows.flatMap((row) => {
        const channel = toChannel(row);
        return channel === null ? [] : [channel];
      }),
    };
  }, Effect.mapError(storageError));

  const readChannel = Effect.fn("NotificationService.readChannel")(function* (id: string) {
    const row = yield* readChannelRow(id);
    const channel = row === undefined ? null : toChannel(row);
    if (channel === null) return yield* new NotificationError({ reason: "not-found" });
    return channel;
  });

  const upsertChannel = Effect.fn("NotificationService.upsertChannel")(function* (
    raw: NotificationChannelUpsertInput,
  ) {
    const input = yield* decodeUpsert(raw).pipe(
      Effect.mapError((cause) => new NotificationError({ reason: "invalid-config", cause })),
    );
    const { secret, ...config } = input.config;
    const existingRow = input.id === undefined ? undefined : yield* readChannelRow(input.id);
    if (input.id !== undefined && existingRow === undefined)
      return yield* new NotificationError({ reason: "not-found" });
    const existing =
      existingRow === undefined
        ? Option.none<StoredChannelConfig>()
        : decodeStoredConfig(existingRow.configJson);
    const projectId =
      input.projectId === undefined ? (existingRow?.projectId ?? null) : input.projectId;
    if (projectId !== null) yield* requireProject(projectId);
    let secretChange: { readonly set: string } | "keep" | "clear";
    if (secret === NOTIFICATION_MASKED_SECRET) {
      // A kept secret signs for the destination it was entered for, never a new one.
      if (
        Option.isNone(existing) ||
        existing.value.hasSecret !== true ||
        destinationOf(existing.value) !== destinationOf(config)
      )
        return yield* new NotificationError({ reason: "credentials-required" });
      secretChange = "keep";
    } else if (secret === undefined || secret.trim() === "") {
      secretChange = "clear";
    } else {
      secretChange = { set: secret };
    }
    const { iso } = yield* now;
    const id = input.id ?? NotificationChannelId.make(yield* random.uuidV4());
    const stored: StoredChannelConfig = {
      ...config,
      ...(secretChange === "clear" ? {} : { hasSecret: true }),
    };
    if (typeof secretChange === "object")
      yield* secrets.set(secretName(id), new TextEncoder().encode(secretChange.set));
    if (secretChange === "clear" && Option.isSome(existing) && existing.value.hasSecret === true)
      yield* secrets.remove(secretName(id));
    const filters = yield* encodeFilters(input.filters ?? {});
    const storedJson = yield* encodeStoredConfig(stored);
    const enabled = (input.enabled ?? (existingRow ? existingRow.enabled === 1 : true)) ? 1 : 0;
    yield* sql`INSERT INTO notification_channels
        (id, project_id, kind, name, enabled, config_json, filters_json, created_at, updated_at)
        VALUES (${id}, ${projectId}, ${config.kind}, ${input.name}, ${enabled},
          ${storedJson}, ${filters}, ${iso}, ${iso})
        ON CONFLICT (id) DO UPDATE SET project_id = excluded.project_id, kind = excluded.kind,
          name = excluded.name, enabled = excluded.enabled, config_json = excluded.config_json,
          filters_json = excluded.filters_json, updated_at = excluded.updated_at`;
    return yield* readChannel(id);
  }, Effect.mapError(storageError));

  const deleteChannel = Effect.fn("NotificationService.deleteChannel")(function* (
    input: NotificationChannelKey,
  ) {
    const rows = yield* sql`DELETE FROM notification_channels WHERE id = ${input.id} RETURNING id`;
    if (rows.length === 0) return yield* new NotificationError({ reason: "not-found" });
    // Spelled out so it holds on a connection without foreign keys enabled.
    yield* sql`DELETE FROM notification_deliveries WHERE channel_id = ${input.id}`;
    buckets.delete(input.id);
    yield* secrets.remove(secretName(input.id)).pipe(Effect.ignore);
  }, Effect.mapError(storageError));

  const testChannel = Effect.fn("NotificationService.testChannel")(function* (
    input: NotificationChannelKey,
  ) {
    const row = yield* readChannelRow(input.id);
    const config = row === undefined ? Option.none() : decodeStoredConfig(row.configJson);
    if (row === undefined || Option.isNone(config))
      return yield* new NotificationError({ reason: "not-found" });
    const secret = config.value.hasSecret === true ? yield* readSecret(row.id) : null;
    const { iso } = yield* now;
    const outcome = yield* post(
      config.value,
      yield* encodeTestBody({ type: "notification.test", channelId: row.id, sentAt: iso }),
      "notification.test",
      `test-${yield* random.uuidV4()}`,
      secret,
    );
    return {
      ok: outcome._tag === "sent",
      httpStatus: outcome.httpStatus ?? null,
      error: outcome._tag === "sent" ? null : outcome.error,
    };
  }, Effect.mapError(storageError));

  const listEvents = Effect.fn("NotificationService.listEvents")(function* (
    input: NotificationEventListInput,
  ) {
    const limit = Math.min(100, Math.max(1, input.limit ?? 50));
    const cursor = input.cursor ?? 0;
    const rows = yield* sql<EventRow>`SELECT id, project_id AS "projectId",
          assessment_id AS "assessmentId", finding_id AS "findingId", type, severity,
          snapshot_json AS "snapshotJson", created_at AS "createdAt"
        FROM notification_events WHERE project_id = ${input.projectId}
        ORDER BY created_at DESC, id DESC LIMIT ${limit + 1} OFFSET ${cursor}`;
    return {
      events: rows.slice(0, limit).map(toEvent),
      nextCursor: rows.length > limit ? cursor + limit : null,
    };
  }, Effect.mapError(storageError));

  const deliveryColumns = sql`delivery.id, delivery.event_id AS "eventId",
    delivery.channel_id AS "channelId", channel.name AS "channelName", delivery.status,
    delivery.attempts, delivery.next_attempt_at AS "nextAttemptAt",
    delivery.last_error AS "lastError", delivery.created_at AS "createdAt",
    delivery.updated_at AS "updatedAt"`;

  const listDeliveries = Effect.fn("NotificationService.listDeliveries")(function* (
    input: NotificationDeliveryListInput,
  ) {
    const limit = Math.min(100, Math.max(1, input.limit ?? 50));
    const cursor = input.cursor ?? 0;
    const projectId = input.projectId ?? null;
    const channelId = input.channelId ?? null;
    const eventId = input.eventId ?? null;
    const status = input.status ?? null;
    const rows = yield* sql<NotificationDeliverySummary>`SELECT ${deliveryColumns}
        FROM notification_deliveries AS delivery
        JOIN notification_channels AS channel ON channel.id = delivery.channel_id
        JOIN notification_events AS event ON event.id = delivery.event_id
        WHERE (${projectId} IS NULL OR event.project_id = ${projectId})
          AND (${channelId} IS NULL OR delivery.channel_id = ${channelId})
          AND (${eventId} IS NULL OR delivery.event_id = ${eventId})
          AND (${status} IS NULL OR delivery.status = ${status})
        ORDER BY delivery.created_at DESC, delivery.id DESC
        LIMIT ${limit + 1} OFFSET ${cursor}`;
    return {
      deliveries: rows.slice(0, limit),
      nextCursor: rows.length > limit ? cursor + limit : null,
    };
  }, Effect.mapError(storageError));

  const resendDelivery = Effect.fn("NotificationService.resendDelivery")(function* (
    input: NotificationDeliveryResendInput,
  ) {
    const { iso } = yield* now;
    // A delivery still queued or in flight keeps its place and its lease.
    yield* sql`UPDATE notification_deliveries SET status = 'pending', attempts = 0,
        next_attempt_at = ${iso}, lease_until = NULL, last_error = NULL, updated_at = ${iso}
        WHERE id = ${input.id} AND status IN ('sent', 'failed', 'skipped')`;
    const rows = yield* sql<NotificationDeliverySummary>`SELECT ${deliveryColumns}
        FROM notification_deliveries AS delivery
        JOIN notification_channels AS channel ON channel.id = delivery.channel_id
        WHERE delivery.id = ${input.id}`;
    if (rows[0] === undefined) return yield* new NotificationError({ reason: "not-found" });
    return rows[0];
  }, Effect.mapError(storageError));

  return NotificationService.of({
    fanOut,
    fanOutPending,
    dispatchDue,
    start,
    listChannels,
    upsertChannel,
    deleteChannel,
    testChannel,
    listEvents,
    listDeliveries,
    resendDelivery,
  });
});

export const layer = Layer.effect(NotificationService, make);
/** The service with its live webhook transport; needs SqlClient, SecureRandom and the secret store. */
export const layerLive = layer.pipe(Layer.provide(NotificationTransport.layer));
