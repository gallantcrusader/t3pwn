import * as Schema from "effect/Schema";
import {
  CommandId,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode, ProviderInteractionMode } from "./providerPolicy.ts";
import {
  OrchestrationV2CreationSource,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
} from "./orchestrationV2.ts";

// Ids, revisions and input names are open values the server checks against its catalog, so a
// client keeps decoding the list when an environment on another version adds or revises one.
const SecurityWorkflowTemplateId = TrimmedNonEmptyString.check(Schema.isMaxLength(40));

export const SecurityWorkflowInputs = Schema.Record(
  Schema.String,
  Schema.String.check(Schema.isMaxLength(32_000)),
);
export type SecurityWorkflowInputs = typeof SecurityWorkflowInputs.Type;

export const SecurityWorkflowSelection = Schema.Struct({
  templateId: SecurityWorkflowTemplateId,
  revision: PositiveInt,
  inputs: SecurityWorkflowInputs,
});
export type SecurityWorkflowSelection = typeof SecurityWorkflowSelection.Type;

export const SecurityWorkflowTemplate = Schema.Struct({
  id: SecurityWorkflowTemplateId,
  revision: PositiveInt,
  name: Schema.String,
  description: Schema.String,
  inputs: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      label: Schema.String,
      required: Schema.Boolean,
    }),
  ),
  instructions: Schema.Array(Schema.String),
});
export type SecurityWorkflowTemplate = typeof SecurityWorkflowTemplate.Type;

export const SecurityWorkflowStartInput = Schema.Struct({
  ...SecurityWorkflowSelection.fields,
  commandId: CommandId,
  projectId: ProjectId,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy,
  creationSource: Schema.optional(OrchestrationV2CreationSource),
});
export type SecurityWorkflowStartInput = typeof SecurityWorkflowStartInput.Type;

export const SecurityWorkflowStartResult = Schema.Struct({ threadId: ThreadId });

export class SecurityWorkflowError extends Schema.TaggedError<SecurityWorkflowError>()(
  "SecurityWorkflowError",
  {
    reason: Schema.Literals(["unknown-template", "missing-input", "launch-failed"]),
    /** The required input that was empty, for `missing-input`. */
    input: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "unknown-template":
        return "Unknown security workflow template or revision. Use an id and revision from the template list.";
      case "missing-input":
        return `The security workflow needs a value for its "${this.input ?? "required"}" input.`;
      case "launch-failed":
        return "The security workflow thread could not be started.";
    }
  }
}
