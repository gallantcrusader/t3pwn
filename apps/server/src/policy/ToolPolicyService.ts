// oxlint-disable effecttsgo/node-builtin-import -- audit digests hash synchronously with Node's crypto.
import * as NodeCrypto from "node:crypto";

import { AssessmentId } from "@t3tools/contracts/assessment";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ToolApprovalDecisionInput,
  ToolApprovalDecisionResult,
  ToolApprovalEntry,
  ToolApprovalId,
  ToolApprovalListInput,
  ToolApprovalListResult,
  type ToolApprovalStatus,
  ToolAuditEntry,
  ToolAuditId,
  ToolAuditListInput,
  ToolAuditListResult,
  type ToolAuditStatus,
  type ToolPolicyAction,
  ToolPolicyDecision,
  type ToolPolicyEffectiveAction,
  ToolPolicyError,
  type ToolPolicyEvaluationInput,
  ToolPolicyRule,
  ToolPolicyRuleCreateInput,
  ToolPolicyRuleDeleteInput,
  ToolPolicyRuleId,
  ToolPolicyRuleListInput,
  ToolPolicyRuleListResult,
  ToolPolicyRuleUpdateInput,
} from "@t3tools/contracts/toolPolicy";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import * as NotificationEvents from "../notifications/NotificationEvents.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import {
  type CompiledToolPattern,
  compileToolPattern,
  toolPolicySubject,
} from "./toolPolicyPattern.ts";

/** Who and where a call is evaluated for, after resolving the thread's assessment. */
export interface ToolPolicyContext {
  readonly assessmentId: AssessmentId | null;
  readonly projectId: ProjectId | null;
  readonly threadId: ThreadId | null;
}

export interface ToolPolicyEvaluateOptions {
  /** How long an `ask` waits for a decision before it times out as denied. */
  readonly approvalTimeout?: Duration.Input;
}

export class ToolPolicyService extends Context.Service<
  ToolPolicyService,
  {
    readonly listRules: (
      input: ToolPolicyRuleListInput,
    ) => Effect.Effect<ToolPolicyRuleListResult, ToolPolicyError>;
    readonly createRule: (
      input: ToolPolicyRuleCreateInput,
    ) => Effect.Effect<ToolPolicyRule, ToolPolicyError>;
    readonly updateRule: (
      input: ToolPolicyRuleUpdateInput,
    ) => Effect.Effect<ToolPolicyRule, ToolPolicyError>;
    readonly deleteRule: (input: ToolPolicyRuleDeleteInput) => Effect.Effect<void, ToolPolicyError>;
    /** The thread's assessment and project, from explicit ids first. */
    readonly resolveContext: (
      input: Pick<ToolPolicyEvaluationInput, "assessmentId" | "projectId" | "threadId">,
    ) => Effect.Effect<ToolPolicyContext, ToolPolicyError>;
    /** The first matching rule's action, without waiting on approvals or writing audit. */
    readonly match: (
      input: ToolPolicyEvaluationInput,
    ) => Effect.Effect<ToolPolicyDecision, ToolPolicyError>;
    /**
     * The gate: matches, waits on an approval for `ask`, and records one audit row. The result's
     * action is `allow` or `deny`.
     */
    readonly evaluate: (
      input: ToolPolicyEvaluationInput,
      options?: ToolPolicyEvaluateOptions,
    ) => Effect.Effect<ToolPolicyDecision, ToolPolicyError>;
    /** Creates a pending approval and waits for its decision, timeout, or interruption. */
    readonly requestApproval: (
      input: ToolPolicyEvaluationInput & {
        readonly ruleId: ToolPolicyRuleId | null;
        readonly note: string;
      },
      options?: ToolPolicyEvaluateOptions,
    ) => Effect.Effect<ToolApprovalEntry, ToolPolicyError>;
    /** Repeating the same decision is a no-op; a different one, or one after timeout, conflicts. */
    readonly decideApproval: (
      input: ToolApprovalDecisionInput,
      decidedBy?: string,
    ) => Effect.Effect<ToolApprovalDecisionResult, ToolPolicyError>;
    readonly listApprovals: (
      input: ToolApprovalListInput,
    ) => Effect.Effect<ToolApprovalListResult, ToolPolicyError>;
    /**
     * Every approval as it is created or settled, for live approval cards. Subscribe before
     * listing pending approvals so none is missed in between.
     */
    readonly subscribeApprovals: Effect.Effect<
      PubSub.Subscription<ToolApprovalEntry>,
      never,
      Scope.Scope
    >;
    readonly listAudit: (
      input: ToolAuditListInput,
    ) => Effect.Effect<ToolAuditListResult, ToolPolicyError>;
    readonly recordAudit: (input: {
      readonly context: ToolPolicyContext;
      readonly toolName: string;
      readonly toolInput: unknown;
      readonly action: ToolPolicyAction;
      readonly effectiveAction: ToolPolicyEffectiveAction;
      readonly ruleId: ToolPolicyRuleId | null;
      readonly approvalId: ToolApprovalId | null;
      readonly status: ToolAuditStatus;
    }) => Effect.Effect<ToolAuditEntry, ToolPolicyError>;
    /** Records how an allowed call ended, with a digest of its output. */
    readonly completeAudit: (input: {
      readonly id: ToolAuditId;
      readonly status: "completed" | "failed";
      readonly output?: unknown;
    }) => Effect.Effect<void, ToolPolicyError>;
  }
>()("t3/policy/ToolPolicyService") {}

export const DEFAULT_APPROVAL_TIMEOUT = Duration.minutes(5);
const MAX_STORED_INPUT_CHARS = 8_192;
const DEFAULT_LIST_LIMIT = 100;
const PATTERN_CACHE_LIMIT = 1_000;

const isToolPolicyError = Schema.is(ToolPolicyError);
const storageError = (cause: unknown) =>
  isToolPolicyError(cause) ? cause : new ToolPolicyError({ reason: "storage", cause });
const withStorageErrors = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, ToolPolicyError, R> => Effect.mapError(effect, storageError);

const jsonOf = (value: unknown): string => {
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    return '"[unserializable]"';
  }
};

export const toolPolicyDigest = (value: unknown): string =>
  NodeCrypto.createHash("sha256").update(jsonOf(value)).digest("hex");

/** JSON of `value`, cut to a bound; a cut value is no longer valid JSON. */
const boundedJson = (value: unknown, limit = MAX_STORED_INPUT_CHARS): string => {
  const json = jsonOf(value);
  return json.length <= limit
    ? json
    : `${json.slice(0, limit)}…[truncated ${json.length - limit} chars]`;
};

interface RuleRow {
  readonly id: string;
  readonly project_id: string | null;
  readonly assessment_id: string | null;
  readonly priority: number;
  readonly tool_pattern: string;
  readonly action: ToolPolicyAction;
  readonly note: string;
  readonly enabled: number;
  readonly builtin: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface ApprovalRow {
  readonly id: string;
  readonly assessment_id: string | null;
  readonly thread_id: string | null;
  readonly tool_name: string;
  readonly tool_input_json: string;
  readonly action: ToolPolicyAction;
  readonly status: ToolApprovalStatus;
  readonly rule_id: string | null;
  readonly requested_at: string;
  readonly decided_at: string | null;
  readonly decided_by: string | null;
  readonly note: string;
}

interface AuditRow {
  readonly id: string;
  readonly assessment_id: string | null;
  readonly thread_id: string | null;
  readonly tool_name: string;
  readonly input_digest: string;
  readonly input_json: string;
  readonly action: ToolPolicyAction;
  readonly effective_action: ToolPolicyEffectiveAction;
  readonly rule_id: string | null;
  readonly approval_id: string | null;
  readonly status: ToolAuditStatus;
  readonly output_digest: string | null;
  readonly created_at: string;
}

const nullable = <A>(value: string | null, make: (value: string) => A): A | null =>
  value === null ? null : make(value);

const toRule = (row: RuleRow): ToolPolicyRule => ({
  id: ToolPolicyRuleId.make(row.id),
  projectId: nullable(row.project_id, ProjectId.make),
  assessmentId: nullable(row.assessment_id, AssessmentId.make),
  priority: row.priority,
  toolPattern: row.tool_pattern,
  action: row.action,
  note: row.note,
  enabled: row.enabled === 1,
  builtin: row.builtin === 1,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toApproval = (row: ApprovalRow): ToolApprovalEntry => ({
  id: ToolApprovalId.make(row.id),
  assessmentId: nullable(row.assessment_id, AssessmentId.make),
  threadId: nullable(row.thread_id, ThreadId.make),
  toolName: row.tool_name,
  toolInputJson: row.tool_input_json,
  action: row.action,
  status: row.status,
  ruleId: nullable(row.rule_id, ToolPolicyRuleId.make),
  requestedAt: row.requested_at,
  decidedAt: row.decided_at,
  decidedBy: row.decided_by,
  note: row.note,
});

const toAudit = (row: AuditRow): ToolAuditEntry => ({
  id: ToolAuditId.make(row.id),
  assessmentId: nullable(row.assessment_id, AssessmentId.make),
  threadId: nullable(row.thread_id, ThreadId.make),
  toolName: row.tool_name,
  inputDigest: row.input_digest,
  inputJson: row.input_json,
  action: row.action,
  effectiveAction: row.effective_action,
  ruleId: nullable(row.rule_id, ToolPolicyRuleId.make),
  approvalId: nullable(row.approval_id, ToolApprovalId.make),
  status: row.status,
  outputDigest: row.output_digest,
  createdAt: row.created_at,
});

const invalidPattern = (pattern: string) => {
  const compiled = compileToolPattern(pattern);
  return "error" in compiled
    ? Effect.fail(new ToolPolicyError({ reason: "invalid", detail: compiled.error }))
    : Effect.void;
};

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

const make = Effect.fn("ToolPolicyService.make")(function* (options?: ToolPolicyEvaluateOptions) {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const judgeTextGeneration = yield* Effect.serviceOption(TextGeneration.TextGeneration);
  const judgeSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const notificationEvents = yield* Effect.serviceOption(NotificationEvents.NotificationEvents);
  const defaultTimeout = options?.approvalTimeout ?? DEFAULT_APPROVAL_TIMEOUT;
  const changes = yield* PubSub.unbounded<ToolApprovalEntry>();
  // Waiters live only in this process; one registers before its row exists, so a decision can
  // never land between the insert and the wait.
  const waiters = new Map<string, Deferred.Deferred<ToolApprovalStatus>>();
  const patterns = new Map<string, CompiledToolPattern | null>();

  const compiled = (pattern: string): CompiledToolPattern | null => {
    const cached = patterns.get(pattern);
    if (cached !== undefined) return cached;
    if (patterns.size >= PATTERN_CACHE_LIMIT) patterns.clear();
    const result = compileToolPattern(pattern);
    const value = "error" in result ? null : result;
    patterns.set(pattern, value);
    return value;
  };

  // A previous process's waiters are gone, so its pending approvals can never be answered.
  const restartedAt = yield* nowIso;
  yield* withStorageErrors(sql`UPDATE tool_approvals
      SET status = 'cancelled', decided_at = ${restartedAt}, decided_by = 'system',
        note = 'The server restarted while this approval was pending.'
      WHERE status = 'pending'`).pipe(
    Effect.catch((cause) => Effect.logWarning("Could not clear stale tool approvals", { cause })),
  );

  const readRule = Effect.fn("ToolPolicyService.readRule")(function* (id: string) {
    const rows = yield* withStorageErrors(
      sql<RuleRow>`SELECT * FROM tool_policy_rules WHERE id = ${id}`,
    );
    if (rows[0] === undefined) return yield* new ToolPolicyError({ reason: "not-found" });
    return toRule(rows[0]);
  });

  const readApproval = Effect.fn("ToolPolicyService.readApproval")(function* (id: string) {
    const rows = yield* withStorageErrors(
      sql<ApprovalRow>`SELECT * FROM tool_approvals WHERE id = ${id}`,
    );
    if (rows[0] === undefined) return yield* new ToolPolicyError({ reason: "not-found" });
    return toApproval(rows[0]);
  });

  const listRules: ToolPolicyService["Service"]["listRules"] = Effect.fn(
    "ToolPolicyService.listRules",
  )(function* (input) {
    const assessmentId = input.assessmentId ?? null;
    const projectId = input.projectId ?? null;
    const rows = yield* withStorageErrors(sql<RuleRow>`SELECT * FROM tool_policy_rules
        WHERE (${assessmentId} IS NULL OR assessment_id = ${assessmentId})
          AND (${projectId} IS NULL OR (project_id = ${projectId} AND assessment_id IS NULL))
        ORDER BY CASE WHEN assessment_id IS NOT NULL THEN 0
            WHEN project_id IS NOT NULL THEN 1 ELSE 2 END,
          priority DESC, created_at ASC, id ASC`);
    return { rules: rows.map(toRule) };
  }, NodeSqliteClient.readOnly);

  const createRule: ToolPolicyService["Service"]["createRule"] = Effect.fn(
    "ToolPolicyService.createRule",
  )(function* (input) {
    yield* invalidPattern(input.toolPattern);
    const id = ToolPolicyRuleId.make(yield* random.uuidV4());
    const now = yield* nowIso;
    yield* withStorageErrors(sql`INSERT INTO tool_policy_rules
        (id, project_id, assessment_id, priority, tool_pattern, action, note, enabled, builtin,
          created_at, updated_at)
        VALUES (${id}, ${input.projectId ?? null}, ${input.assessmentId ?? null},
          ${input.priority ?? 0}, ${input.toolPattern}, ${input.action}, ${input.note ?? ""},
          ${input.enabled === false ? 0 : 1}, 0, ${now}, ${now})`);
    return yield* readRule(id);
  });

  const updateRule: ToolPolicyService["Service"]["updateRule"] = Effect.fn(
    "ToolPolicyService.updateRule",
  )(function* (input) {
    const current = yield* readRule(input.id);
    if (input.toolPattern !== undefined) yield* invalidPattern(input.toolPattern);
    const now = yield* nowIso;
    const enabled = input.enabled ?? current.enabled;
    yield* withStorageErrors(sql`UPDATE tool_policy_rules SET
          priority = ${input.priority ?? current.priority},
          tool_pattern = ${input.toolPattern ?? current.toolPattern},
          action = ${input.action ?? current.action},
          note = ${input.note ?? current.note},
          enabled = ${enabled ? 1 : 0},
          updated_at = ${now}
        WHERE id = ${input.id}`);
    return yield* readRule(input.id);
  });

  const deleteRule: ToolPolicyService["Service"]["deleteRule"] = Effect.fn(
    "ToolPolicyService.deleteRule",
  )(function* (input) {
    const rows = yield* withStorageErrors(
      sql`DELETE FROM tool_policy_rules WHERE id = ${input.id} RETURNING id`,
    );
    if (rows.length === 0) return yield* new ToolPolicyError({ reason: "not-found" });
  });

  const resolveContext: ToolPolicyService["Service"]["resolveContext"] = Effect.fn(
    "ToolPolicyService.resolveContext",
  )(function* (input) {
    const threadId = input.threadId ?? null;
    if (input.assessmentId !== undefined) {
      if (input.projectId !== undefined)
        return { assessmentId: input.assessmentId, projectId: input.projectId, threadId };
      const rows = yield* withStorageErrors(sql<{ readonly project_id: string }>`
          SELECT project_id FROM assessments WHERE id = ${input.assessmentId}`);
      return {
        assessmentId: input.assessmentId,
        projectId: nullable(rows[0]?.project_id ?? null, ProjectId.make),
        threadId,
      };
    }
    if (threadId === null)
      return { assessmentId: null, projectId: input.projectId ?? null, threadId };
    const rows = yield* withStorageErrors(sql<{
      readonly id: string;
      readonly project_id: string;
    }>`SELECT id, project_id FROM assessments
        WHERE deleted_at IS NULL AND (planner_thread_id = ${threadId}
          OR control_thread_id = ${threadId}
          OR id IN (SELECT assessment_id FROM assessment_workers WHERE thread_id = ${threadId}))
        ORDER BY created_at DESC LIMIT 1`);
    const row = rows[0];
    return {
      assessmentId: nullable(row?.id ?? null, AssessmentId.make),
      projectId: input.projectId ?? nullable(row?.project_id ?? null, ProjectId.make),
      threadId,
    };
  }, NodeSqliteClient.readOnly);

  const matchIn = Effect.fn("ToolPolicyService.matchIn")(function* (
    context: ToolPolicyContext,
    toolName: string,
    toolInput: unknown,
  ) {
    const rows = yield* withStorageErrors(sql<RuleRow>`SELECT * FROM tool_policy_rules
        WHERE enabled = 1 AND (
          (assessment_id IS NULL AND project_id IS NULL)
          OR (assessment_id IS NULL AND project_id = ${context.projectId})
          OR assessment_id = ${context.assessmentId})
        ORDER BY CASE WHEN assessment_id IS NOT NULL THEN 0
            WHEN project_id IS NOT NULL THEN 1 ELSE 2 END,
          priority DESC, created_at ASC, id ASC`);
    const subject = toolPolicySubject(toolInput);
    for (const row of rows) {
      const pattern = compiled(row.tool_pattern);
      if (pattern === null) {
        yield* Effect.logWarning("Skipping a tool policy rule whose pattern does not compile", {
          ruleId: row.id,
        });
        continue;
      }
      if (pattern.matches(toolName, subject)) return toRule(row);
    }
    return undefined;
  }, NodeSqliteClient.readOnly);

  const match: ToolPolicyService["Service"]["match"] = Effect.fn("ToolPolicyService.match")(
    function* (input) {
      const context = yield* resolveContext(input);
      const rule = yield* matchIn(context, input.toolName, input.toolInput);
      return {
        action: rule?.action ?? "allow",
        ruleId: rule?.id ?? null,
        note: rule?.note ?? "",
      };
    },
  );

  const publish = (approval: ToolApprovalEntry) => PubSub.publish(changes, approval);

  const settle = Effect.fn("ToolPolicyService.settle")(function* (
    id: ToolApprovalId,
    status: Exclude<ToolApprovalStatus, "pending">,
    decidedBy: string,
    note: string | undefined,
  ) {
    const now = yield* nowIso;
    const rows = yield* withStorageErrors(sql<ApprovalRow>`UPDATE tool_approvals
        SET status = ${status}, decided_at = ${now}, decided_by = ${decidedBy},
          note = COALESCE(${note ?? null}, note)
        WHERE id = ${id} AND status = 'pending' RETURNING *`);
    if (rows[0] === undefined) return undefined;
    const approval = toApproval(rows[0]);
    const waiter = waiters.get(id);
    if (waiter !== undefined) yield* Deferred.succeed(waiter, status);
    yield* publish(approval);
    return approval;
  });

  const requestApproval: ToolPolicyService["Service"]["requestApproval"] = Effect.fn(
    "ToolPolicyService.requestApproval",
  )(function* (input, evaluateOptions) {
    const context = yield* resolveContext(input);
    const id = ToolApprovalId.make(yield* random.uuidV4());
    const waiter = yield* Deferred.make<ToolApprovalStatus>();
    waiters.set(id, waiter);
    const timeout = evaluateOptions?.approvalTimeout ?? defaultTimeout;
    return yield* Effect.gen(function* () {
      const now = yield* nowIso;
      const rows = yield* withStorageErrors(sql<ApprovalRow>`INSERT INTO tool_approvals
          (id, assessment_id, thread_id, tool_name, tool_input_json, action, status, rule_id,
            requested_at, note)
          VALUES (${id}, ${context.assessmentId}, ${context.threadId}, ${input.toolName},
            ${boundedJson(input.toolInput)}, 'ask', 'pending', ${input.ruleId}, ${now},
            ${input.note})
          RETURNING *`);
      if (rows[0] !== undefined) {
        yield* publish(toApproval(rows[0]));
        const events = Option.getOrUndefined(notificationEvents);
        if (events !== undefined && context.projectId !== null) {
          yield* events
            .recordApprovalPending({
              projectId: context.projectId,
              assessmentId: context.assessmentId,
              approvalId: id,
              toolName: input.toolName,
            })
            .pipe(Effect.ignore);
        }
      }
      const decided = yield* Deferred.await(waiter).pipe(Effect.timeoutOption(timeout));
      if (Option.isNone(decided)) {
        const timedOut = yield* settle(id, "timeout", "timeout", undefined);
        if (timedOut !== undefined) return timedOut;
      }
      return yield* readApproval(id);
    }).pipe(
      Effect.onInterrupt(() => settle(id, "cancelled", "system", undefined).pipe(Effect.ignore)),
      Effect.ensuring(Effect.sync(() => waiters.delete(id))),
    );
  });

  const decideApproval: ToolPolicyService["Service"]["decideApproval"] = Effect.fn(
    "ToolPolicyService.decideApproval",
  )(function* (input, decidedBy = "user") {
    const status = input.decision === "allow" ? "allowed" : "denied";
    const settled = yield* settle(input.id, status, decidedBy, input.note);
    if (settled !== undefined) return { approval: settled, changed: true };
    const current = yield* readApproval(input.id);
    if (current.status === status) return { approval: current, changed: false };
    return yield* new ToolPolicyError({ reason: "conflict", detail: current.status });
  });

  const listApprovals: ToolPolicyService["Service"]["listApprovals"] = Effect.fn(
    "ToolPolicyService.listApprovals",
  )(function* (input) {
    const rows = yield* withStorageErrors(sql<ApprovalRow>`SELECT * FROM tool_approvals
        WHERE (${input.assessmentId ?? null} IS NULL OR assessment_id = ${input.assessmentId ?? null})
          AND (${input.threadId ?? null} IS NULL OR thread_id = ${input.threadId ?? null})
          AND (${input.status ?? null} IS NULL OR status = ${input.status ?? null})
        ORDER BY requested_at DESC, id DESC
        LIMIT ${input.limit ?? DEFAULT_LIST_LIMIT}`);
    return { approvals: rows.map(toApproval) };
  }, NodeSqliteClient.readOnly);

  const listAudit: ToolPolicyService["Service"]["listAudit"] = Effect.fn(
    "ToolPolicyService.listAudit",
  )(function* (input) {
    const rows = yield* withStorageErrors(sql<AuditRow>`SELECT * FROM tool_audit
        WHERE (${input.assessmentId ?? null} IS NULL OR assessment_id = ${input.assessmentId ?? null})
          AND (${input.threadId ?? null} IS NULL OR thread_id = ${input.threadId ?? null})
          AND (${input.before ?? null} IS NULL OR created_at < ${input.before ?? null})
        ORDER BY created_at DESC, id DESC
        LIMIT ${input.limit ?? DEFAULT_LIST_LIMIT}`);
    return { entries: rows.map(toAudit) };
  }, NodeSqliteClient.readOnly);

  const recordAudit: ToolPolicyService["Service"]["recordAudit"] = Effect.fn(
    "ToolPolicyService.recordAudit",
  )(function* (input) {
    const id = ToolAuditId.make(yield* random.uuidV4());
    const now = yield* nowIso;
    const rows = yield* withStorageErrors(sql<AuditRow>`INSERT INTO tool_audit
        (id, assessment_id, thread_id, tool_name, input_digest, input_json, action,
          effective_action, rule_id, approval_id, status, created_at)
        VALUES (${id}, ${input.context.assessmentId}, ${input.context.threadId},
          ${input.toolName}, ${toolPolicyDigest(input.toolInput)}, ${boundedJson(input.toolInput)},
          ${input.action}, ${input.effectiveAction}, ${input.ruleId}, ${input.approvalId},
          ${input.status}, ${now})
        RETURNING *`);
    if (rows[0] === undefined) return yield* new ToolPolicyError({ reason: "storage" });
    return toAudit(rows[0]);
  });

  const completeAudit: ToolPolicyService["Service"]["completeAudit"] = Effect.fn(
    "ToolPolicyService.completeAudit",
  )(function* (input) {
    const digest = input.output === undefined ? null : toolPolicyDigest(input.output);
    yield* withStorageErrors(sql`UPDATE tool_audit
        SET status = ${input.status}, output_digest = ${digest}
        WHERE id = ${input.id}`);
  });

  const JUDGE_TOOLS: ReadonlySet<string> = new Set([
    "Bash",
    "PowerShell",
    "Write",
    "Edit",
    "MultiEdit",
  ]);

  const judge = Effect.fn("ToolPolicyService.judge")(function* (
    context: ToolPolicyContext,
    toolName: string,
    toolInput: unknown,
  ) {
    const textGeneration = Option.getOrUndefined(judgeTextGeneration);
    const settings = Option.getOrUndefined(judgeSettings);
    if (textGeneration === undefined || settings === undefined || !JUDGE_TOOLS.has(toolName)) {
      return null;
    }
    const current = yield* settings.getSettings;
    const modelSelection = current.textGenerationModelSelection ?? current.defaultModelSelection;
    if (modelSelection === null || modelSelection === undefined) return null;
    const answer = yield* textGeneration
      .generateThreadTitle({
        cwd: "/",
        message: [
          "Classify this coding-agent tool call for a pentest workspace.",
          "Reply with exactly one word: ALLOW, ASK, or DENY.",
          `Tool: ${toolName}`,
          `Input: ${boundedJson(toolInput)}`,
        ].join("\n"),
        instructions:
          "You judge whether a tool call is safe to run without a human. ALLOW safe, ASK uncertain or destructive, DENY clearly dangerous or outside a pentest workspace.",
        modelSelection,
        projectId: context.projectId ?? undefined,
      })
      .pipe(
        Effect.timeout("10 seconds"),
        Effect.orElseSucceed(() => null),
      );
    if (answer === null) return null;
    const verdict = /^\s*(allow|ask|deny)\b/i.exec(answer.title)?.[1]?.toLowerCase();
    return verdict === "allow" || verdict === "ask" || verdict === "deny" ? verdict : null;
  });

  // A rule miss gets a narrow LLM judge for write-capable tools; no rule and no judge still allows.
  const evaluate: ToolPolicyService["Service"]["evaluate"] = Effect.fn(
    "ToolPolicyService.evaluate",
  )(function* (input, evaluateOptions) {
    const context = yield* resolveContext(input);
    const rule = yield* matchIn(context, input.toolName, input.toolInput);
    let action: ToolPolicyAction = rule?.action ?? "allow";
    const ruleId = rule?.id ?? null;
    let note = rule?.note ?? "";
    if (rule === null) {
      const judged = yield* judge(context, input.toolName, input.toolInput).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (judged !== null) {
        action = judged;
        note = "LLM judge fallback.";
      }
    }
    const audit = (
      effectiveAction: ToolPolicyEffectiveAction,
      status: ToolAuditStatus,
      approvalId: ToolApprovalId | null,
    ) =>
      recordAudit({
        context,
        toolName: input.toolName,
        toolInput: input.toolInput,
        action,
        effectiveAction,
        ruleId,
        approvalId,
        status,
      });
    if (action !== "ask") {
      const entry = yield* audit(action, action === "allow" ? "allowed" : "denied", null);
      return { action, ruleId, note, auditId: entry.id };
    }
    const approval = yield* requestApproval(
      {
        ...input,
        ...(context.assessmentId === null ? {} : { assessmentId: context.assessmentId }),
        ...(context.projectId === null ? {} : { projectId: context.projectId }),
        ruleId,
        note,
      },
      evaluateOptions,
    ).pipe(Effect.onInterrupt(() => audit("deny", "cancelled", null).pipe(Effect.ignore)));
    const allowed = approval.status === "allowed";
    const status: ToolAuditStatus = approval.status === "pending" ? "cancelled" : approval.status;
    const entry = yield* audit(allowed ? "allow" : "deny", status, approval.id);
    return {
      action: allowed ? "allow" : "deny",
      ruleId,
      note:
        approval.status === "timeout"
          ? `${note}${note === "" ? "" : " "}No one approved this call in time.`
          : approval.note,
      approvalId: approval.id,
      auditId: entry.id,
    };
  });

  return ToolPolicyService.of({
    listRules,
    createRule,
    updateRule,
    deleteRule,
    resolveContext,
    match,
    evaluate,
    requestApproval,
    decideApproval,
    listApprovals,
    subscribeApprovals: PubSub.subscribe(changes),
    listAudit,
    recordAudit,
    completeAudit,
  });
});

export const layerWith = (
  options?: ToolPolicyEvaluateOptions,
): Layer.Layer<ToolPolicyService, never, SqlClient.SqlClient | SecureRandom.SecureRandom> =>
  Layer.effect(ToolPolicyService, make(options));

export const layer = layerWith();
