import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";
import { TargetAssetId } from "./targetAsset.ts";

export const AssessmentId = TrimmedNonEmptyString.pipe(Schema.brand("AssessmentId"));
export type AssessmentId = typeof AssessmentId.Type;

export const AssessmentStatus = Schema.Literals([
  "created",
  "queued",
  "running",
  "paused",
  "settling",
  "done",
  "timeout",
  "stopped",
  "failed",
  "deleted",
]);
export type AssessmentStatus = typeof AssessmentStatus.Type;

export const AssessmentNodeKind = Schema.Literals([
  "goal",
  "intent",
  "fact",
  "finding",
  "hint",
  "digest",
]);
export type AssessmentNodeKind = typeof AssessmentNodeKind.Type;

export const AssessmentNodeState = Schema.String;
export type AssessmentNodeState = typeof AssessmentNodeState.Type;

const payload = Schema.Record(Schema.String, Schema.Unknown);

export const AssessmentEngineState = Schema.Literals([
  "idle",
  "queued",
  "running",
  "planning",
  "waiting",
]);
export type AssessmentEngineState = typeof AssessmentEngineState.Type;

export const AssessmentCategory = Schema.Literals([
  "web",
  "api",
  "network",
  "cloud",
  "mobile",
  "other",
]);
export type AssessmentCategory = typeof AssessmentCategory.Type;

export const AssessmentTag = TrimmedNonEmptyString.check(Schema.isMaxLength(40));
export const AssessmentTags = Schema.Array(AssessmentTag).check(Schema.isMaxLength(20));
export type AssessmentTags = typeof AssessmentTags.Type;

/** Models tried in order when the primary planner or worker model fails. */
export const AssessmentFallbackModels = Schema.Array(ModelSelection).check(Schema.isMaxLength(4));
export type AssessmentFallbackModels = typeof AssessmentFallbackModels.Type;

export const Assessment = Schema.Struct({
  id: AssessmentId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
  description: Schema.String,
  goal: Schema.String,
  status: AssessmentStatus,
  paused: Schema.Boolean,
  coverageEnabled: Schema.Boolean,
  trafficCaptureEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  plannerRound: NonNegativeInt,
  workerSlots: NonNegativeInt,
  deadlineAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  plannerModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  workerModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  engineStatus: Schema.optionalKey(AssessmentEngineState),
  heartbeatAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  category: Schema.optionalKey(AssessmentCategory),
  tags: Schema.optionalKey(AssessmentTags),
  plannerFallbackModels: Schema.optionalKey(AssessmentFallbackModels),
  workerFallbackModels: Schema.optionalKey(AssessmentFallbackModels),
  archivedAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Assessment = typeof Assessment.Type;

export const AssessmentCreateInput = Schema.Struct({
  projectId: ProjectId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(32_000))),
  goal: Schema.String.check(Schema.isMaxLength(32_000)),
  workerSlots: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }))),
  /** Planner and worker model for the autonomous engine; it can also be set when starting. */
  modelSelection: Schema.optional(ModelSelection),
  deadlineAt: Schema.optional(IsoDateTime),
});
export type AssessmentCreateInput = typeof AssessmentCreateInput.Type;

export const AssessmentEngineStartInput = Schema.Struct({
  assessmentId: AssessmentId,
  modelSelection: ModelSelection,
  workerSlots: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }))),
  deadlineAt: Schema.optional(IsoDateTime),
});
export type AssessmentEngineStartInput = typeof AssessmentEngineStartInput.Type;

export const AssessmentEngineStatus = Schema.Struct({
  assessmentId: AssessmentId,
  engineStatus: AssessmentEngineState,
  /** Whether this server currently runs the assessment's engine loop. */
  running: Schema.Boolean,
  activeWorkers: NonNegativeInt,
  openIntents: NonNegativeInt,
  runningIntents: NonNegativeInt,
  lastHeartbeatAt: Schema.NullOr(IsoDateTime),
});
export type AssessmentEngineStatus = typeof AssessmentEngineStatus.Type;

export const AssessmentDeleteInput = Schema.Struct({ id: AssessmentId });
export type AssessmentDeleteInput = typeof AssessmentDeleteInput.Type;

export const AssessmentTrafficCaptureInput = Schema.Struct({
  id: AssessmentId,
  enabled: Schema.Boolean,
});
export type AssessmentTrafficCaptureInput = typeof AssessmentTrafficCaptureInput.Type;

export const AssessmentListInput = Schema.Struct({
  projectId: ProjectId,
  status: Schema.optional(AssessmentStatus),
  /** True lists only archived assessments, false only the others. Omitted lists both. */
  archived: Schema.optional(Schema.Boolean),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  offset: Schema.optional(NonNegativeInt),
});
export type AssessmentListInput = typeof AssessmentListInput.Type;

export const AssessmentListResult = Schema.Struct({
  assessments: Schema.Array(Assessment),
  total: NonNegativeInt,
});
export type AssessmentListResult = typeof AssessmentListResult.Type;

export const AssessmentKey = Schema.Struct({ id: AssessmentId });
export type AssessmentKey = typeof AssessmentKey.Type;

export const AssessmentControlInput = Schema.Struct({
  id: AssessmentId,
  action: Schema.Literals(["pause", "resume", "stop"]),
});
export type AssessmentControlInput = typeof AssessmentControlInput.Type;

export const AssessmentTarget = Schema.Struct({
  id: TrimmedNonEmptyString,
  assessmentId: AssessmentId,
  kind: Schema.Literals([
    "company",
    "root_domain",
    "subdomain",
    "ip",
    "cidr",
    "icp",
    "keyword",
    "asset",
  ]),
  value: TrimmedNonEmptyString.check(Schema.isMaxLength(2_048)),
  assetId: Schema.NullOr(TargetAssetId),
  source: Schema.Literals(["auto", "agent", "manual"]),
  reason: Schema.String,
  createdAt: IsoDateTime,
});
export type AssessmentTarget = typeof AssessmentTarget.Type;

export const AssessmentTargetAddInput = Schema.Struct({
  assessmentId: AssessmentId,
  entries: Schema.Array(
    Schema.Struct({
      kind: AssessmentTarget["fields"]["kind"],
      value: TrimmedNonEmptyString.check(Schema.isMaxLength(2_048)),
      reason: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
});
export type AssessmentTargetAddInput = typeof AssessmentTargetAddInput.Type;

export const AssessmentNodeSummary = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: AssessmentNodeKind,
  state: AssessmentNodeState,
  summary: Schema.String,
  priority: NonNegativeInt,
  assetIds: Schema.Array(TargetAssetId),
});
export type AssessmentNodeSummary = typeof AssessmentNodeSummary.Type;

export const AssessmentNode = Schema.Struct({
  id: TrimmedNonEmptyString,
  assessmentId: AssessmentId,
  kind: AssessmentNodeKind,
  state: AssessmentNodeState,
  payload,
  priority: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type AssessmentNode = typeof AssessmentNode.Type;

const emptySummaries = Effect.succeed([] as ReadonlyArray<AssessmentNodeSummary>);

export const AssessmentOverview = Schema.Struct({
  assessment: Assessment,
  goals: Schema.Array(AssessmentNodeSummary),
  hints: Schema.Array(AssessmentNodeSummary).pipe(Schema.withDecodingDefault(emptySummaries)),
  openIntents: Schema.Array(AssessmentNodeSummary),
  runningIntents: Schema.Array(AssessmentNodeSummary),
  recentDoneIntents: Schema.Array(AssessmentNodeSummary).pipe(
    Schema.withDecodingDefault(emptySummaries),
  ),
  recentFacts: Schema.Array(AssessmentNodeSummary),
  findings: Schema.Array(AssessmentNodeSummary),
  counts: Schema.Struct({
    facts: NonNegativeInt,
    findings: NonNegativeInt,
    doneIntents: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
    openIntents: NonNegativeInt,
  }),
});
export type AssessmentOverview = typeof AssessmentOverview.Type;

export const AssessmentFactInput = Schema.Struct({
  assessmentId: AssessmentId,
  intentId: Schema.optional(Schema.String),
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)),
  detail: Schema.optional(Schema.String.check(Schema.isMaxLength(32_000))),
  evidence: Schema.optional(Schema.String.check(Schema.isMaxLength(32_000))),
  confidence: Schema.optional(Schema.Literals(["observed", "inferred"])),
  assetIds: Schema.optional(Schema.Array(TargetAssetId).check(Schema.isMaxLength(64))),
});
export type AssessmentFactInput = typeof AssessmentFactInput.Type;

export const AssessmentIntentInput = Schema.Struct({
  assessmentId: AssessmentId,
  summaries: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(4_000))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(20),
  ),
  priority: Schema.optional(NonNegativeInt.check(Schema.isLessThanOrEqualTo(10))),
  assetIds: Schema.optional(Schema.Array(TargetAssetId).check(Schema.isMaxLength(64))),
  parentIds: Schema.optional(Schema.Array(Schema.String).check(Schema.isMaxLength(64))),
});
export type AssessmentIntentInput = typeof AssessmentIntentInput.Type;

export const AssessmentGoalInput = Schema.Struct({
  assessmentId: AssessmentId,
  goals: Schema.Array(
    Schema.Struct({
      text: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)),
      vulnClass: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
});
export type AssessmentGoalInput = typeof AssessmentGoalInput.Type;

export class AssessmentError extends Schema.TaggedError<AssessmentError>()("AssessmentError", {
  reason: Schema.Literals([
    "not-found",
    "invalid",
    "out-of-scope",
    "conflict",
    "storage",
    "launch-failed",
  ]),
  target: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "not-found":
        return "The assessment was not found.";
      case "invalid":
        return `The assessment is not valid${this.target === undefined ? "" : `: ${this.target}`}.`;
      case "out-of-scope":
        return `The target ${this.target ?? ""} is outside the engagement scope.`;
      case "conflict":
        return `The assessment changed before this action could apply${this.target === undefined ? "" : `: ${this.target}`}.`;
      case "storage":
        return "The assessment could not be saved or loaded.";
      case "launch-failed":
        return `The assessment could not start its ${this.target ?? "thread"}.`;
    }
  }
}

export const AssessmentCoverageEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: AssessmentTarget["fields"]["kind"],
  value: TrimmedNonEmptyString,
  assetId: Schema.NullOr(TargetAssetId),
  assetCount: NonNegativeInt,
  factCount: NonNegativeInt,
  findingCount: NonNegativeInt,
  covered: Schema.Boolean,
});
export type AssessmentCoverageEntry = typeof AssessmentCoverageEntry.Type;

export const AssessmentCoverage = Schema.Struct({
  assessmentId: AssessmentId,
  entries: Schema.Array(AssessmentCoverageEntry),
  counts: Schema.Struct({
    targets: NonNegativeInt,
    covered: NonNegativeInt,
    uncovered: NonNegativeInt,
    assets: NonNegativeInt,
    facts: NonNegativeInt,
    findings: NonNegativeInt,
  }),
});
export type AssessmentCoverage = typeof AssessmentCoverage.Type;

export const AssessmentGateDecision = Schema.Struct({
  allowed: Schema.Boolean,
  reason: Schema.String,
  matchedTargetId: Schema.NullOr(Schema.String),
});
export type AssessmentGateDecision = typeof AssessmentGateDecision.Type;

const nodeId = TrimmedNonEmptyString.check(Schema.isMaxLength(200));
const assetIdList = Schema.Array(TargetAssetId).check(Schema.isMaxLength(64));

export const AssessmentHintInput = Schema.Struct({
  assessmentId: AssessmentId,
  hints: Schema.Array(
    Schema.Struct({
      text: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)),
      assetIds: Schema.optional(assetIdList),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
});
export type AssessmentHintInput = typeof AssessmentHintInput.Type;

/** `reset` returns a running intent to `open`, for engine retries and recovery. */
export const AssessmentIntentAction = Schema.Literals([
  "claim",
  "complete",
  "block",
  "cancel",
  "reset",
]);
export type AssessmentIntentAction = typeof AssessmentIntentAction.Type;

export const AssessmentIntentControlInput = Schema.Struct({
  assessmentId: AssessmentId,
  intentId: nodeId,
  action: AssessmentIntentAction,
  summary: Schema.optional(Schema.String.check(Schema.isMaxLength(4_000))),
  reason: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
  threadId: Schema.optional(TrimmedNonEmptyString),
  runId: Schema.optional(TrimmedNonEmptyString),
});
export type AssessmentIntentControlInput = typeof AssessmentIntentControlInput.Type;

export const AssessmentIntentControlResult = Schema.Struct({
  intent: AssessmentNodeSummary,
  activityId: NonNegativeInt,
});
export type AssessmentIntentControlResult = typeof AssessmentIntentControlResult.Type;

export const AssessmentActivityEntry = Schema.Struct({
  id: NonNegativeInt,
  assessmentId: AssessmentId,
  type: TrimmedNonEmptyString,
  nodeId: Schema.NullOr(Schema.String),
  intentId: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(Schema.String),
  runId: Schema.NullOr(Schema.String),
  worker: Schema.String,
  detail: Schema.NullOr(Schema.Unknown),
  createdAt: IsoDateTime,
});
export type AssessmentActivityEntry = typeof AssessmentActivityEntry.Type;

export const AssessmentActivityRecordInput = Schema.Struct({
  assessmentId: AssessmentId,
  type: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  nodeId: Schema.optional(Schema.String),
  intentId: Schema.optional(Schema.String),
  threadId: Schema.optional(Schema.String),
  runId: Schema.optional(Schema.String),
  worker: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  detail: Schema.optional(Schema.Unknown),
});
export type AssessmentActivityRecordInput = typeof AssessmentActivityRecordInput.Type;

export const AssessmentActivityListInput = Schema.Struct({
  assessmentId: AssessmentId,
  /** Exclusive upper bound on activity id; pass the previous page's `nextCursor`. */
  cursor: Schema.optional(NonNegativeInt),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type AssessmentActivityListInput = typeof AssessmentActivityListInput.Type;

export const AssessmentActivityListResult = Schema.Struct({
  entries: Schema.Array(AssessmentActivityEntry),
  nextCursor: Schema.NullOr(NonNegativeInt),
});
export type AssessmentActivityListResult = typeof AssessmentActivityListResult.Type;

export const AssessmentGoalMetInput = Schema.Struct({
  assessmentId: AssessmentId,
  goalId: nodeId,
  evidence: Schema.optional(Schema.String.check(Schema.isMaxLength(8_000))),
});
export type AssessmentGoalMetInput = typeof AssessmentGoalMetInput.Type;

export const AssessmentWorkerTraceInput = Schema.Struct({
  assessmentId: AssessmentId,
  mode: Schema.Literals(["list", "search", "get"]),
  /** The caller's own intent, excluded from list and search. */
  intentId: Schema.optional(nodeId),
  activityId: Schema.optional(NonNegativeInt),
  query: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(500))),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type AssessmentWorkerTraceInput = typeof AssessmentWorkerTraceInput.Type;

export const AssessmentWorkerTraceResult = Schema.Struct({
  entries: Schema.Array(AssessmentActivityEntry),
});
export type AssessmentWorkerTraceResult = typeof AssessmentWorkerTraceResult.Type;

export const AssessmentKillWorkInput = Schema.Struct({
  assessmentId: AssessmentId,
  intentId: nodeId,
});
export type AssessmentKillWorkInput = typeof AssessmentKillWorkInput.Type;

export const AssessmentSteerWorkInput = Schema.Struct({
  assessmentId: AssessmentId,
  intentId: nodeId,
  message: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)),
});
export type AssessmentSteerWorkInput = typeof AssessmentSteerWorkInput.Type;

export const AssessmentGraphInput = Schema.Struct({
  assessmentId: AssessmentId,
  nodeLimit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000 }))),
  edgeLimit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2_000 }))),
  anchorLimit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2_000 }))),
});
export type AssessmentGraphInput = typeof AssessmentGraphInput.Type;

export const AssessmentGraphNode = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: AssessmentNodeKind,
  state: AssessmentNodeState,
  summary: Schema.String,
  priority: NonNegativeInt,
  createdAt: IsoDateTime,
});
export type AssessmentGraphNode = typeof AssessmentGraphNode.Type;

export const AssessmentEdgeRel = Schema.Literals([
  "spawns",
  "derived_from",
  "yields",
  "proves",
  "covers",
]);
export type AssessmentEdgeRel = typeof AssessmentEdgeRel.Type;

export const AssessmentGraphEdge = Schema.Struct({
  srcId: TrimmedNonEmptyString,
  rel: AssessmentEdgeRel,
  dstId: TrimmedNonEmptyString,
});
export type AssessmentGraphEdge = typeof AssessmentGraphEdge.Type;

export const AssessmentGraphAnchor = Schema.Struct({
  nodeId: TrimmedNonEmptyString,
  assetId: TargetAssetId,
});
export type AssessmentGraphAnchor = typeof AssessmentGraphAnchor.Type;

export const AssessmentGraph = Schema.Struct({
  assessmentId: AssessmentId,
  nodes: Schema.Array(AssessmentGraphNode),
  edges: Schema.Array(AssessmentGraphEdge),
  anchors: Schema.Array(AssessmentGraphAnchor),
  counts: Schema.Struct({
    nodes: NonNegativeInt,
    edges: NonNegativeInt,
    anchors: NonNegativeInt,
  }),
});
export type AssessmentGraph = typeof AssessmentGraph.Type;

export const AssessmentTodoStatus = Schema.Literals(["pending", "in_progress", "completed"]);
export type AssessmentTodoStatus = typeof AssessmentTodoStatus.Type;

export const AssessmentTodo = Schema.Struct({
  position: NonNegativeInt,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(2_000)),
  status: AssessmentTodoStatus,
});
export type AssessmentTodo = typeof AssessmentTodo.Type;

export const AssessmentTodosInput = Schema.Struct({ assessmentId: AssessmentId });
export type AssessmentTodosInput = typeof AssessmentTodosInput.Type;

export const AssessmentTodosUpdateInput = Schema.Struct({
  assessmentId: AssessmentId,
  todos: Schema.Array(
    Schema.Struct({
      text: TrimmedNonEmptyString.check(Schema.isMaxLength(2_000)),
      status: AssessmentTodoStatus,
    }),
  ).check(Schema.isMaxLength(100)),
});
export type AssessmentTodosUpdateInput = typeof AssessmentTodosUpdateInput.Type;

export const AssessmentConstraint = Schema.Struct({
  id: TrimmedNonEmptyString,
  assessmentId: AssessmentId,
  type: Schema.Literals(["allow", "deny"]),
  text: Schema.String,
  createdAt: IsoDateTime,
});
export type AssessmentConstraint = typeof AssessmentConstraint.Type;

export const AssessmentConstraintAddInput = Schema.Struct({
  assessmentId: AssessmentId,
  constraints: Schema.Array(
    Schema.Struct({
      type: AssessmentConstraint.fields.type,
      text: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
});
export type AssessmentConstraintAddInput = typeof AssessmentConstraintAddInput.Type;

export const AssessmentPlanInput = Schema.Struct({
  assessmentId: AssessmentId,
  modelSelection: ModelSelection,
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
});
export type AssessmentPlanInput = typeof AssessmentPlanInput.Type;

export const AssessmentPlanResult = Schema.Struct({
  assessmentId: AssessmentId,
  round: NonNegativeInt,
  threadId: TrimmedNonEmptyString,
  runId: Schema.NullOr(Schema.String),
  completed: Schema.Boolean,
  /** The planner run's final status, or null while it still runs or could not be read. */
  runStatus: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type AssessmentPlanResult = typeof AssessmentPlanResult.Type;

export const AssessmentDispatchInput = Schema.Struct({
  assessmentId: AssessmentId,
  intentId: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
  /** Engine worker slot; its thread is reused across intents. Manual dispatch omits it. */
  workerSlot: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 7 }))),
});
export type AssessmentDispatchInput = typeof AssessmentDispatchInput.Type;

export const AssessmentDispatchResult = Schema.Struct({
  assessmentId: AssessmentId,
  intent: AssessmentNodeSummary,
  threadId: TrimmedNonEmptyString,
  runId: Schema.NullOr(Schema.String),
});
export type AssessmentDispatchResult = typeof AssessmentDispatchResult.Type;
