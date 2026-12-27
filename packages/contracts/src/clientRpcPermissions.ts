import * as Schema from "effect/Schema";
import { GitPreparePullRequestThreadInput, GitRunStackedActionInput } from "./git.ts";
import {
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
  mcpClientScopes,
} from "./auth.ts";
import { PeerLinkLinkPairingInput } from "./peerLink.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS } from "./rpc.ts";

/** Incremental client enforcement; the server still authorizes every request. */
export const CLIENT_GUARDED_RPC_SCOPES = {
  [WS_METHODS.learningRecord]: AuthOrchestrationOperateScope,
  [WS_METHODS.learningEdit]: AuthOrchestrationOperateScope,
  [WS_METHODS.learningDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.learningSuggestionsApprove]: AuthOrchestrationOperateScope,
  [WS_METHODS.learningSuggestionsDiscard]: AuthOrchestrationOperateScope,
  [WS_METHODS.learningSuggestionsRestore]: AuthOrchestrationOperateScope,
  [WS_METHODS.learningSettingsSet]: AuthOrchestrationOperateScope,
  [WS_METHODS.securitySkillsSet]: AuthOrchestrationOperateScope,
  [WS_METHODS.securityWorkflowsStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.assetsEnrich]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsTriggersUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsTriggersDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsTriggersRunDue]: AuthOrchestrationOperateScope,
  [WS_METHODS.policyRulesCreate]: AuthOrchestrationOperateScope,
  [WS_METHODS.policyRulesUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.policyRulesDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.policyApprovalsDecide]: AuthOrchestrationOperateScope,
  [WS_METHODS.notificationChannelsUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.notificationChannelsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.notificationChannelsTest]: AuthOrchestrationOperateScope,
  [WS_METHODS.notificationDeliveriesResend]: AuthOrchestrationOperateScope,
  [WS_METHODS.findingReportGenerate]: AuthOrchestrationOperateScope,
  [WS_METHODS.findingRetestStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.findingRetestVerdict]: AuthOrchestrationOperateScope,
  [WS_METHODS.findingRetestCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.findingDeepen]: AuthOrchestrationOperateScope,
  [WS_METHODS.scopeUpdate]: AuthSettingsWriteScope,
  [WS_METHODS.scopeRestore]: AuthSettingsWriteScope,
  [WS_METHODS.providerAuthRemoveMethod]: AuthProvidersManageScope,
  // An MCP sign-in stores a credential for the agent, as an account sign-in does.
  [WS_METHODS.providerMcpSignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignOut]: AuthProvidersManageScope,
  [WS_METHODS.providerMcpSignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.previewClose]: AuthPreviewOperateScope,
  // Stopping a server signals its processes, as closing a terminal does.
  [WS_METHODS.previewStopLocalServer]: AuthTerminalOperateScope,
  [WS_METHODS.serverRunStorageCleanup]: AuthSettingsWriteScope,
  // Restarts the server, as an update does.
  [WS_METHODS.serverReclaimDatabaseSpace]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverCheckOtlpEndpoint]: AuthSettingsWriteScope,
  [WS_METHODS.serverSetTelemetryTier]: AuthSettingsWriteScope,
  [WS_METHODS.serverCheckSecretSource]: AuthSettingsWriteScope,
  // The agent's commands can read the stored key, as they can read what a sent message names.
  [WS_METHODS.secretsStorePasted]: AuthOrchestrationOperateScope,
  // Listing models spends the stored API key, so only those who can choose a model may.
  [WS_METHODS.serverListTextGeneratorModels]: AuthSettingsWriteScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRunAction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdateComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSubmitReview]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsReplyToThread]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetThreadResolution]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetReaction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetFilesViewed]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsRequestReviewers]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetLabels]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesCreate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesComment]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesSetState]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesReact]: AuthSourceControlWriteScope,
  // A tracker credential and a project's binding are settings, saved under the same grant.
  [WS_METHODS.issueTrackersConnect]: AuthSettingsWriteScope,
  [WS_METHODS.issueTrackersBindProject]: AuthSettingsWriteScope,
  // Writing a guide runs a model on this environment's providers, which reading one does not.
  [WS_METHODS.pullRequestsGenerateReviewGuide]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsCreateFromThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadsMoveWorkspace]: AuthOrchestrationOperateScope,
  [WS_METHODS.sourceControlCloneRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlPublishRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlStar]: AuthSourceControlWriteScope,
  // Signing in replaces the server's GitHub credential, as saving a token in Settings does.
  [WS_METHODS.sourceControlSignInStart]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInWait]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInCancel]: AuthSettingsWriteScope,
  [WS_METHODS.projectCloneStart]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneCancel]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneRetry]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsPull]: AuthSourceControlWriteScope,
  [WS_METHODS.gitRunStackedAction]: AuthSourceControlWriteScope,
  [WS_METHODS.gitPreparePullRequestThread]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCreateWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsRemoveWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.workspaceAddTaskFolderRepository]: AuthSourceControlWriteScope,
  // The server runs an approved layout command: approving one is running code there, as a terminal does.
  [WS_METHODS.workspaceApproveLayoutCommands]: AuthTerminalOperateScope,
  [WS_METHODS.vcsCreateRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsSwitchRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsInit]: AuthSourceControlWriteScope,

  // Starts an agent session on this environment that can read its logs and database.
  [WS_METHODS.serverPrepareTriage]: AuthOrchestrationOperateScope,
  [WS_METHODS.assetsUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsCreate]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsControl]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentTargetsAdd]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentGoalsAdd]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentIntentsAdd]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentFactsRecord]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsEngineStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsOperationsTemplatesCreate]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsOperationsTemplatesUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsOperationsTemplatesDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsOperationsCreateFromTemplate]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsOperationsInherit]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsOperationsTagsUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsOperationsPromptVersionsUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsOperationsFallbacksUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsOperationsArchive]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsOperationsDigestsRefresh]: AuthOrchestrationOperateScope,
  [WS_METHODS.assessmentsOperationsScopeSync]: AuthOrchestrationOperateScope,
  [WS_METHODS.findingsCreate]: AuthOrchestrationOperateScope,
  [WS_METHODS.findingsUpdateStatus]: AuthOrchestrationOperateScope,
  [WS_METHODS.findingsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.swarmsStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.swarmsStop]: AuthOrchestrationOperateScope,
  [WS_METHODS.swarmsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.swarmsResume]: AuthOrchestrationOperateScope,
  [WS_METHODS.swarmsPost]: AuthOrchestrationOperateScope,
  [WS_METHODS.swarmsBoardWrite]: AuthOrchestrationOperateScope,
  [WS_METHODS.swarmsBoardDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.findingsMerge]: AuthOrchestrationOperateScope,
  [WS_METHODS.findingsUnmerge]: AuthOrchestrationOperateScope,
  [WS_METHODS.findingsStartWorkflow]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksSetEnabled]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.homeWidgetsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.homeWidgetsApplyEdits]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRunNow]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRotateWebhookToken]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: AuthOrchestrationOperateScope,
  // An answer, a resume and a cancel each decide what a run's agents do next.
  [WS_METHODS.workflowsAnswer]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsResume]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsCancel]: AuthOrchestrationOperateScope,
  // The server runs this file: saving it is running code there, as a terminal does.
  [WS_METHODS.workflowsSaveDefinition]: AuthTerminalOperateScope,
  [WS_METHODS.workflowsDeleteDefinition]: AuthTerminalOperateScope,
  // Force stop kills agent processes, as Stop on a terminal does.
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: AuthOrchestrationOperateScope,
  // A guest link hands thread access to someone outside, like a pairing link.
  [WS_METHODS.guestShareCreate]: AuthAccessWriteScope,
  // Approving releases a host file to another session, like handing out a link.
  [WS_METHODS.assetsDecideDownloadRequest]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksLink]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksUnlink]: AuthAccessWriteScope,
  // A link lets every agent here reach the other environment: Settings' bar.
  [WS_METHODS.peerLinksAnswerRequest]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairClient]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairLink]: AuthAccessWriteScope,
  // Moving a thread ends its work here and starts it on the linked environment.
  [WS_METHODS.threadHandoffStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffAdopt]: AuthOrchestrationOperateScope,
  // Send stores and sends a report from a thread's turn: the bar of running that thread.
  [WS_METHODS.agentFeedbackAnswerRequest]: AuthOrchestrationOperateScope,
} as const;
export type ClientGuardedRpcTag = keyof typeof CLIENT_GUARDED_RPC_SCOPES;

const decodePrepareThread = Schema.decodeUnknownSync(GitPreparePullRequestThreadInput);
const decodeStackedAction = Schema.decodeUnknownSync(GitRunStackedActionInput);
const decodeLinkPairing = Schema.decodeUnknownSync(PeerLinkLinkPairingInput);

export function clientRpcRequiredScopes(
  method: string,
  input: unknown,
): readonly AuthEnvironmentScope[] {
  if (method === WS_METHODS.gitPreparePullRequestThread && input !== undefined) {
    const payload = decodePrepareThread(input);
    if (payload.mode === "worktree" && payload.threadId !== undefined)
      return [AuthSourceControlWriteScope, AuthOrchestrationOperateScope];
  }
  if (method === WS_METHODS.gitRunStackedAction && input !== undefined) {
    const payload = decodeStackedAction(input);
    if (
      payload.threadId !== undefined &&
      (payload.action === "create_pr" || payload.action === "commit_push_pr")
    )
      return [AuthSourceControlWriteScope, AuthOrchestrationReadScope];
  }
  // Handing out access takes holding it: the caller gets back a credential it can spend itself.
  if (method === WS_METHODS.peerLinksPairLink && input !== undefined) {
    const held = mcpClientScopes(decodeLinkPairing(input).access);
    return [AuthAccessWriteScope, ...held];
  }
  if (method === WS_METHODS.guestShareCreate) {
    return [AuthAccessWriteScope, AuthOrchestrationReadScope];
  }
  if (method === WS_METHODS.assetsDecideDownloadRequest) {
    return [AuthAccessWriteScope, AuthFilesystemReadScope];
  }
  // Checking a secret source resolves a caller-named reference and applies it to providers.
  if (method === WS_METHODS.serverCheckSecretSource) {
    return [AuthSettingsWriteScope, AuthProvidersManageScope];
  }
  return Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)
    ? [CLIENT_GUARDED_RPC_SCOPES[method as ClientGuardedRpcTag]]
    : [];
}
