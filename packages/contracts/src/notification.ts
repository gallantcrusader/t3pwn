import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { AssessmentId, AssessmentStatus } from "./assessment.ts";
import { FindingId, FindingSeverity, FindingStatus } from "./finding.ts";
import { TargetAssetId } from "./targetAsset.ts";

export const NotificationChannelId = TrimmedNonEmptyString.pipe(
  Schema.brand("NotificationChannelId"),
);
export type NotificationChannelId = typeof NotificationChannelId.Type;
export const NotificationEventId = TrimmedNonEmptyString.pipe(Schema.brand("NotificationEventId"));
export type NotificationEventId = typeof NotificationEventId.Type;
export const NotificationDeliveryId = TrimmedNonEmptyString.pipe(
  Schema.brand("NotificationDeliveryId"),
);
export type NotificationDeliveryId = typeof NotificationDeliveryId.Type;

/** Every kind the store accepts. Only `webhook` can be configured today. */
export const NotificationChannelKind = Schema.Literals([
  "webhook",
  "email",
  "telegram",
  "dingtalk",
  "feishu",
  "wecom",
]);
export type NotificationChannelKind = typeof NotificationChannelKind.Type;
export const NotificationEventType = Schema.Literals([
  "finding.created",
  "finding.status_changed",
  "assessment.finished",
  "approval.pending",
  "retest.completed",
  "assessment.blocked",
]);
export type NotificationEventType = typeof NotificationEventType.Type;
export const NotificationDeliveryStatus = Schema.Literals([
  "pending",
  "sending",
  "sent",
  "failed",
  "skipped",
]);
export type NotificationDeliveryStatus = typeof NotificationDeliveryStatus.Type;

/** Stands in for a stored credential when a channel is read back, and keeps it on save. */
export const NOTIFICATION_MASKED_SECRET = "__masked__";

const WebhookUrl = TrimmedNonEmptyString.check(
  Schema.isMaxLength(2048),
  Schema.isPattern(/^https?:\/\/[^\s]+$/i),
);
export const NotificationWebhookConfig = Schema.Struct({
  kind: Schema.Literal("webhook"),
  url: WebhookUrl,
  /**
   * Signs each body as `X-T3-Signature: sha256=<hmac>`. Reads back as the masked placeholder;
   * sending the placeholder keeps the stored secret, which a changed `url` does not allow.
   */
  secret: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
  /** Allows loopback and link-local destinations. Private network addresses are always allowed. */
  allowLocal: Schema.optional(Schema.Boolean),
  ratePerMinute: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 600 }))),
});
export type NotificationWebhookConfig = typeof NotificationWebhookConfig.Type;
export const NotificationBotConfig = Schema.Struct({
  kind: Schema.Literals(["dingtalk", "feishu", "wecom"]),
  url: WebhookUrl,
  secret: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
  ratePerMinute: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 600 }))),
});
export type NotificationBotConfig = typeof NotificationBotConfig.Type;
export const NotificationTelegramConfig = Schema.Struct({
  kind: Schema.Literal("telegram"),
  chatId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  /** Bot token; reads back masked. */
  secret: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
  baseUrl: Schema.optional(WebhookUrl),
  ratePerMinute: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 600 }))),
});
export type NotificationTelegramConfig = typeof NotificationTelegramConfig.Type;
export const NotificationChannelConfig = Schema.Union([
  NotificationWebhookConfig,
  NotificationBotConfig,
  NotificationTelegramConfig,
]);
export type NotificationChannelConfig = typeof NotificationChannelConfig.Type;

/** `merged` and `unmerged` stand for a report folded into, or split from, a primary. */
export const NotificationStatusChange = Schema.Literals([
  ...FindingStatus.literals,
  "merged",
  "unmerged",
]);
export type NotificationStatusChange = typeof NotificationStatusChange.Type;

const FilterTerm = TrimmedNonEmptyString.check(Schema.isMaxLength(100));
/** Every set filter must match. Unset filters match everything. */
export const NotificationFilters = Schema.Struct({
  minSeverity: Schema.optional(FindingSeverity),
  assessmentIds: Schema.optional(Schema.Array(AssessmentId).check(Schema.isMaxLength(100))),
  /** Matches an event whose finding concerns any of these assets. */
  assetIds: Schema.optional(Schema.Array(TargetAssetId).check(Schema.isMaxLength(100))),
  /** Case-insensitive terms matched against the finding's vulnerability class, else its title. */
  vulnClassInclude: Schema.optional(Schema.Array(FilterTerm).check(Schema.isMaxLength(50))),
  vulnClassExclude: Schema.optional(Schema.Array(FilterTerm).check(Schema.isMaxLength(50))),
  /** Status changes to notify about. Unset or empty sends none. */
  statusChanges: Schema.optional(
    Schema.Array(NotificationStatusChange).check(Schema.isMaxLength(8)),
  ),
});
export type NotificationFilters = typeof NotificationFilters.Type;

export const NotificationChannel = Schema.Struct({
  id: NotificationChannelId,
  /** Null for a channel that receives every project's events. */
  projectId: Schema.NullOr(ProjectId),
  kind: NotificationChannelKind,
  name: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  config: NotificationChannelConfig,
  filters: NotificationFilters,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type NotificationChannel = typeof NotificationChannel.Type;
export const NotificationChannelUpsertInput = Schema.Struct({
  /** Omit to create a channel. */
  id: Schema.optional(NotificationChannelId),
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  enabled: Schema.optional(Schema.Boolean),
  config: NotificationChannelConfig,
  filters: Schema.optional(NotificationFilters),
});
export type NotificationChannelUpsertInput = typeof NotificationChannelUpsertInput.Type;
export const NotificationChannelKey = Schema.Struct({ id: NotificationChannelId });
export type NotificationChannelKey = typeof NotificationChannelKey.Type;
export const NotificationChannelListInput = Schema.Struct({
  /** Lists the global channels and this project's. Omit for every channel. */
  projectId: Schema.optional(ProjectId),
});
export type NotificationChannelListInput = typeof NotificationChannelListInput.Type;
export const NotificationChannelListResult = Schema.Struct({
  channels: Schema.Array(NotificationChannel),
});
export type NotificationChannelListResult = typeof NotificationChannelListResult.Type;
export const NotificationChannelTestResult = Schema.Struct({
  ok: Schema.Boolean,
  httpStatus: Schema.NullOr(Schema.Int),
  /** Redacted. */
  error: Schema.NullOr(Schema.String),
});
export type NotificationChannelTestResult = typeof NotificationChannelTestResult.Type;

/** What the finding looked like when the event was recorded. */
export const NotificationEventSnapshot = Schema.Struct({
  title: Schema.String,
  severity: Schema.NullOr(FindingSeverity),
  status: Schema.NullOr(FindingStatus),
  previousStatus: Schema.optional(Schema.NullOr(FindingStatus)),
  transition: Schema.optional(Schema.Literals(["status", "merged", "unmerged"])),
  mergedInto: Schema.optional(Schema.NullOr(FindingId)),
  threadId: Schema.optional(Schema.NullOr(ThreadId)),
  vulnClass: Schema.optional(Schema.NullOr(Schema.String)),
  assetIds: Schema.Array(TargetAssetId),
  /** Set on `assessment.finished` events; `title` is then the assessment's title. */
  assessmentStatus: Schema.optional(AssessmentStatus),
  /** Set on `approval.pending` events. */
  approvalId: Schema.optional(Schema.NullOr(Schema.String)),
  toolName: Schema.optional(Schema.NullOr(Schema.String)),
  /** Set on `retest.completed` events. */
  retestId: Schema.optional(Schema.NullOr(Schema.String)),
  verdict: Schema.optional(Schema.NullOr(Schema.String)),
  /** Set on `assessment.blocked` events. */
  intentId: Schema.optional(Schema.NullOr(Schema.String)),
  blockedReason: Schema.optional(Schema.NullOr(Schema.String)),
});
export type NotificationEventSnapshot = typeof NotificationEventSnapshot.Type;
export const NotificationEventSummary = Schema.Struct({
  id: NotificationEventId,
  projectId: ProjectId,
  assessmentId: Schema.NullOr(AssessmentId),
  findingId: Schema.NullOr(FindingId),
  type: NotificationEventType,
  severity: Schema.NullOr(FindingSeverity),
  snapshot: NotificationEventSnapshot,
  createdAt: IsoDateTime,
});
export type NotificationEventSummary = typeof NotificationEventSummary.Type;
export const NotificationDeliverySummary = Schema.Struct({
  id: NotificationDeliveryId,
  eventId: NotificationEventId,
  channelId: NotificationChannelId,
  channelName: Schema.String,
  status: NotificationDeliveryStatus,
  attempts: NonNegativeInt,
  nextAttemptAt: IsoDateTime,
  /** Redacted. */
  lastError: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type NotificationDeliverySummary = typeof NotificationDeliverySummary.Type;

const PageLimit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }));
export const NotificationEventListInput = Schema.Struct({
  projectId: ProjectId,
  cursor: Schema.optional(NonNegativeInt),
  limit: Schema.optional(PageLimit),
});
export type NotificationEventListInput = typeof NotificationEventListInput.Type;
export const NotificationEventListResult = Schema.Struct({
  events: Schema.Array(NotificationEventSummary),
  nextCursor: Schema.NullOr(NonNegativeInt),
});
export type NotificationEventListResult = typeof NotificationEventListResult.Type;
export const NotificationDeliveryListInput = Schema.Struct({
  projectId: Schema.optional(ProjectId),
  channelId: Schema.optional(NotificationChannelId),
  eventId: Schema.optional(NotificationEventId),
  status: Schema.optional(NotificationDeliveryStatus),
  cursor: Schema.optional(NonNegativeInt),
  limit: Schema.optional(PageLimit),
});
export type NotificationDeliveryListInput = typeof NotificationDeliveryListInput.Type;
export const NotificationDeliveryListResult = Schema.Struct({
  deliveries: Schema.Array(NotificationDeliverySummary),
  nextCursor: Schema.NullOr(NonNegativeInt),
});
export type NotificationDeliveryListResult = typeof NotificationDeliveryListResult.Type;
/** Queues a finished delivery again with a fresh retry budget. */
export const NotificationDeliveryResendInput = Schema.Struct({ id: NotificationDeliveryId });
export type NotificationDeliveryResendInput = typeof NotificationDeliveryResendInput.Type;

export class NotificationError extends Schema.TaggedError<NotificationError>()(
  "NotificationError",
  {
    reason: Schema.Literals(["not-found", "credentials-required", "invalid-config", "storage"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "not-found":
        return "The notification channel, project or delivery was not found.";
      case "credentials-required":
        return "The destination changed, so its secret must be entered again.";
      case "invalid-config":
        return "The notification channel settings are not valid.";
      case "storage":
        return "The notification could not be saved or loaded.";
    }
  }
}
