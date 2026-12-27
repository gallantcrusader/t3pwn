import {
  SecurityWorkflowError,
  type SecurityWorkflowStartInput,
} from "@t3tools/contracts/securityWorkflow";
import {
  SECURITY_WORKFLOW_TEMPLATES,
  renderSecurityWorkflow,
  securityWorkflowTag,
} from "@t3tools/shared/securityWorkflows";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";

export type StartInput = Omit<SecurityWorkflowStartInput, "creationSource"> &
  Pick<ThreadLaunch.ThreadLaunchInput, "createdBy" | "creationSource" | "linkOrigin"> & {
    /** Defaults to the template's name. */
    readonly title?: string | undefined;
    /** Added after the template's own tag. */
    readonly tags?: ReadonlyArray<string> | undefined;
    readonly initialMessage?:
      | Pick<
          ThreadLaunch.ThreadLaunchInitialMessage,
          "messageId" | "scheduledTaskId" | "senderThreadId"
        >
      | undefined;
  };

export class SecurityWorkflowService extends Context.Service<
  SecurityWorkflowService,
  {
    readonly listTemplates: Effect.Effect<typeof SECURITY_WORKFLOW_TEMPLATES>;
    /** A run is an ordinary thread: the rendered template is its first message, the tag its link. */
    readonly start: (
      input: StartInput,
    ) => Effect.Effect<ThreadLaunch.ThreadLaunchResult, SecurityWorkflowError>;
  }
>()("t3/securityWorkflows/SecurityWorkflowService") {}

const make = Effect.gen(function* () {
  const launch = yield* ThreadLaunch.ThreadLaunchService;
  const start: SecurityWorkflowService["Service"]["start"] = Effect.fn(
    "SecurityWorkflowService.start",
  )(function* (input) {
    const rendered = renderSecurityWorkflow(input);
    if ("problem" in rendered) {
      return yield* new SecurityWorkflowError(
        rendered.problem === "missing-input"
          ? { reason: rendered.problem, input: rendered.input }
          : { reason: rendered.problem },
      );
    }
    return yield* launch
      .launch({
        commandId: input.commandId,
        projectId: input.projectId,
        title: input.title ?? rendered.template.name,
        tags: [securityWorkflowTag(rendered.template.id), ...(input.tags ?? [])],
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        workspaceStrategy: input.workspaceStrategy,
        createdBy: input.createdBy,
        creationSource: input.creationSource,
        ...(input.linkOrigin === undefined ? {} : { linkOrigin: input.linkOrigin }),
        initialMessage: { ...input.initialMessage, text: rendered.prompt, attachments: [] },
      })
      .pipe(
        Effect.mapError((cause) => new SecurityWorkflowError({ reason: "launch-failed", cause })),
      );
  });
  return SecurityWorkflowService.of({
    listTemplates: Effect.succeed(SECURITY_WORKFLOW_TEMPLATES),
    start,
  });
});

export const layer = Layer.effect(SecurityWorkflowService, make);
