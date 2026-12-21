import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { NotificationEventType } from "./notification.ts";
import { FindingSeverity } from "./finding.ts";
import { AssessmentTemplateId } from "./assessmentOperations.ts";
import { IsoDateTime, NonNegativeInt } from "./baseSchemas.ts";

export const EventTriggerId = TrimmedNonEmptyString.pipe(Schema.brand("EventTriggerId"));
export type EventTriggerId = typeof EventTriggerId.Type;

export const EventTrigger = Schema.Struct({
  id: EventTriggerId,
  projectId: ProjectId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  enabled: Schema.Boolean,
  eventType: NotificationEventType,
  templateId: AssessmentTemplateId,
  modelSelection: ModelSelection,
  workerSlots: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 })),
  minSeverity: Schema.optional(Schema.NullOr(FindingSeverity)),
  lastRunAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type EventTrigger = typeof EventTrigger.Type;

export const EventTriggerListInput = Schema.Struct({ projectId: ProjectId });
export type EventTriggerListInput = typeof EventTriggerListInput.Type;
export const EventTriggerListResult = Schema.Struct({
  triggers: Schema.Array(EventTrigger),
});
export type EventTriggerListResult = typeof EventTriggerListResult.Type;

export const EventTriggerUpsertInput = Schema.Struct({
  id: Schema.optional(EventTriggerId),
  projectId: ProjectId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  enabled: Schema.optional(Schema.Boolean),
  eventType: NotificationEventType,
  templateId: AssessmentTemplateId,
  modelSelection: ModelSelection,
  workerSlots: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }))),
  minSeverity: Schema.optional(Schema.NullOr(FindingSeverity)),
});
export type EventTriggerUpsertInput = typeof EventTriggerUpsertInput.Type;

export const EventTriggerKey = Schema.Struct({ id: EventTriggerId });
export type EventTriggerKey = typeof EventTriggerKey.Type;

export const EventTriggerTickResult = Schema.Struct({
  started: NonNegativeInt,
  skipped: NonNegativeInt,
  failed: NonNegativeInt,
});
export type EventTriggerTickResult = typeof EventTriggerTickResult.Type;

export class EventTriggerError extends Schema.TaggedError<EventTriggerError>()(
  "EventTriggerError",
  {
    reason: Schema.Literals(["not-found", "invalid", "storage"]),
    detail: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "not-found":
        return "The event trigger was not found.";
      case "invalid":
        return `The event trigger is not valid${this.detail === undefined ? "" : `: ${this.detail}`}.`;
      case "storage":
        return "The event trigger could not be saved or loaded.";
    }
  }
}
