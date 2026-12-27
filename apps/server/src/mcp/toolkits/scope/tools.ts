import { EngagementScope, ScopeCheckResult } from "@t3tools/contracts/engagementScope";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import { ProjectId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as ScopeService from "../../../security/ScopeService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    ScopeService.ScopeService,
    ThreadManagementService.ThreadManagementService,
    McpInvocationContext.McpInvocationContext,
  ],
};
const parameters = {
  environmentId: OrchestratorMcpEnvironmentTarget,
  projectId: Schema.optionalKey(ProjectId),
};
export const ScopeToolkit = Toolkit.make(
  Tool.make("get_scope", {
    ...shared,
    description:
      "Read the project's authorized engagement targets and notes. Omit projectId inside a thread. Null means no scope was declared; an empty allowedTargets list authorizes nothing. Scope checks are not an execution sandbox.",
    parameters: Schema.Struct(parameters),
    success: Schema.NullOr(EngagementScope),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
  Tool.make("check_scope", {
    ...shared,
    description:
      "Check one host, host:port, literal IP, CIDR range, HTTP(S) URL, or absolute local repository path against this project's engagement scope before testing it. Omit projectId inside a thread. Missing scope denies authorization. Checks do not resolve DNS or authorize redirects; check each destination separately. Path checks resolve symlinks and require existing paths on the target environment.",
    parameters: Schema.Struct({
      ...parameters,
      target: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
    }),
    success: ScopeCheckResult,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
);
