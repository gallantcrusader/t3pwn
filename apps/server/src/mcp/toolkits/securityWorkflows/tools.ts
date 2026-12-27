import { FindingId } from "@t3tools/contracts/finding";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { OrchestrationV2ThreadLaunchWorkspaceStrategy } from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  SecurityWorkflowSelection,
  SecurityWorkflowTemplate,
} from "@t3tools/contracts/securityWorkflow";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Findings from "../../../findings/FindingsService.ts";
import * as SecurityWorkflows from "../../../securityWorkflows/SecurityWorkflowService.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
    SecurityWorkflows.SecurityWorkflowService,
    Findings.FindingsService,
    SecureRandom.SecureRandom,
  ],
};
const ListTool = Tool.make("list_security_workflows", {
  ...shared,
  description:
    "List security workflow templates: id, revision, inputs and steps. A run is a thread tagged `security-workflow:<id>`.",
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
  success: Schema.Array(SecurityWorkflowTemplate),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const RunTool = Tool.make("run_security_workflow", {
  ...shared,
  description:
    "Start a security workflow as a new thread; its first message is the filled template. Take `templateId`, `revision` and input names from `list_security_workflows`. Only for targets the user is authorized to test. Pass `findingId` to verify or fix a recorded finding: the finding lists the run, and an omitted `finding` input is filled from it. Omit `projectId` and model to inherit yours; modes are yours. To repeat it, use `schedule_task` with `securityWorkflow`. Mention it with its `link`.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    templateId: SecurityWorkflowSelection.fields.templateId,
    revision: SecurityWorkflowSelection.fields.revision,
    inputs: SecurityWorkflowSelection.fields.inputs.annotate({
      description: "Text per template input name, such as `target` and `scope`.",
    }),
    findingId: Schema.optional(FindingId),
    projectId: Schema.optional(ProjectId),
    modelSelection: Schema.optional(ModelSelection),
    workspaceStrategy: Schema.optional(
      OrchestrationV2ThreadLaunchWorkspaceStrategy.annotate({
        description: "Default 'root', the project checkout. See `t3_thread_launch`.",
      }),
    ),
  }),
  success: Schema.Struct({ threadId: ThreadId, link: Schema.String }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

export const SecurityWorkflowToolkit = Toolkit.make(ListTool, RunTool);
