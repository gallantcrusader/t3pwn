import {
  AssessmentDigest,
  AssessmentFallbacks,
  AssessmentPromptVersion,
  AssessmentTemplate,
  AssessmentTemplateId,
  type AssessmentArchiveInput,
  type AssessmentCreateFromTemplateInput,
  type AssessmentDigestListResult,
  type AssessmentDigestRefreshResult,
  type AssessmentExportResult,
  type AssessmentFallbacksUpdateInput,
  type AssessmentInheritInput,
  type AssessmentPromptKind,
  type AssessmentPromptPreviewInput,
  type AssessmentPromptPreviewResult,
  type AssessmentPromptVersionGetInput,
  type AssessmentPromptVersionListInput,
  type AssessmentPromptVersionListResult,
  type AssessmentPromptVersionUpsertInput,
  type AssessmentScopeSyncResult,
  type AssessmentTagsUpdateInput,
  type AssessmentTemplateCreateInput,
  type AssessmentTemplateListInput,
  type AssessmentTemplateListResult,
  type AssessmentTemplateUpdateInput,
  type ScheduledAssessment,
} from "@t3tools/contracts/assessmentOperations";
import {
  AssessmentError,
  AssessmentId,
  AssessmentNodeSummary,
  type AssessmentTarget,
  type Assessment,
  type AssessmentConstraint,
  type AssessmentCreateInput,
  type AssessmentTodo,
} from "@t3tools/contracts/assessment";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { type ProjectId, type ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as ScopeService from "../security/ScopeService.ts";
import { parseScopeRule } from "../security/scopeMatching.ts";
import { AssessmentService } from "./AssessmentService.ts";
import { PROMPT_LIMITS, buildPlannerPrompt, buildWorkerPrompt } from "./AssessmentPromptService.ts";

type Op<I, A> = (input: I) => Effect.Effect<A, AssessmentError>;

export class AssessmentOperationsService extends Context.Service<
  AssessmentOperationsService,
  {
    readonly listTemplates: Op<AssessmentTemplateListInput, AssessmentTemplateListResult>;
    readonly getTemplate: Op<AssessmentTemplateId, AssessmentTemplate>;
    readonly createTemplate: Op<AssessmentTemplateCreateInput, AssessmentTemplate>;
    readonly updateTemplate: Op<AssessmentTemplateUpdateInput, AssessmentTemplate>;
    readonly deleteTemplate: Op<AssessmentTemplateId, void>;
    readonly createFromTemplate: Op<
      AssessmentCreateFromTemplateInput & { readonly scheduledTaskId?: ScheduledTaskId },
      Assessment
    >;
    /**
     * Whether a scheduled task may keep this assessment: its template exists in the project, its
     * targets are in scope, and a newly chosen revision is the template's current one.
     */
    readonly checkSchedule: Op<
      {
        readonly projectId: ProjectId;
        readonly assessment: ScheduledAssessment;
        readonly stored: ScheduledAssessment | undefined;
      },
      void
    >;
    /** Whether an assessment this scheduled task started is still working. */
    readonly scheduledRunActive: Op<ScheduledTaskId, boolean>;
    readonly inherit: Op<AssessmentInheritInput, Assessment>;
    readonly updateTags: Op<AssessmentTagsUpdateInput, Assessment>;
    readonly listPromptVersions: Op<
      AssessmentPromptVersionListInput,
      AssessmentPromptVersionListResult
    >;
    readonly getPromptVersion: Op<AssessmentPromptVersionGetInput, AssessmentPromptVersion | null>;
    readonly upsertPromptVersion: Op<AssessmentPromptVersionUpsertInput, AssessmentPromptVersion>;
    readonly previewPrompt: Op<AssessmentPromptPreviewInput, AssessmentPromptPreviewResult>;
    readonly getFallbacks: Op<AssessmentId, AssessmentFallbacks>;
    readonly updateFallbacks: Op<AssessmentFallbacksUpdateInput, AssessmentFallbacks>;
    readonly archive: Op<AssessmentArchiveInput, Assessment>;
    readonly exportAssessment: Op<AssessmentId, AssessmentExportResult>;
    readonly listDigests: Op<AssessmentId, AssessmentDigestListResult>;
    readonly refreshDigest: Op<AssessmentId, AssessmentDigestRefreshResult>;
    readonly syncScope: Op<AssessmentId, AssessmentScopeSyncResult>;
  }
>()("t3/assessments/AssessmentOperationsService") {}

const isAssessmentError = Schema.is(AssessmentError);
const storageError = (cause: unknown) =>
  isAssessmentError(cause) ? cause : new AssessmentError({ reason: "storage", cause });
const withStorageErrors = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, AssessmentError, R> => Effect.mapError(effect, storageError);
const invalid = (target: string) => new AssessmentError({ reason: "invalid", target });

const jsonText = (value: unknown): string => JSON.stringify(value);
const prettyJson = (value: unknown): string => JSON.stringify(value, null, 2);
const parseJson = <A>(text: string | null, fallback: A): A => {
  if (text === null) return fallback;
  try {
    return JSON.parse(text) as A;
  } catch {
    return fallback;
  }
};

const decodeTemplate = Schema.decodeUnknownEffect(AssessmentTemplate);
const decodePromptVersion = Schema.decodeUnknownEffect(AssessmentPromptVersion);
const decodeFallbacks = Schema.decodeUnknownEffect(AssessmentFallbacks);
const decodeDigest = Schema.decodeUnknownEffect(AssessmentDigest);
const decodeSummary = Schema.decodeUnknownEffect(AssessmentNodeSummary);
const encodeModels = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(ModelSelection)));

const DIGEST_CHARS = 2_000;
const DIGEST_ITEM_CHARS = 120;

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
};

/** One bounded paragraph; items past the budget are counted, not listed. */
export const buildDigestParagraph = (
  intents: ReadonlyArray<{ readonly state: string; readonly summary: string }>,
  facts: ReadonlyArray<{ readonly summary: string }>,
): string => {
  const lead = `Cold history: ${intents.length} finished intent${intents.length === 1 ? "" : "s"} and ${facts.length} fact${facts.length === 1 ? "" : "s"} older than the planner's recent window.`;
  const items = [
    ...intents.map(
      (intent) => `intent (${intent.state}): ${clip(intent.summary, DIGEST_ITEM_CHARS)}`,
    ),
    ...facts.map((fact) => `fact: ${clip(fact.summary, DIGEST_ITEM_CHARS)}`),
  ];
  let text = lead;
  let shown = 0;
  for (const item of items) {
    const remaining = items.length - shown - 1;
    const tail = remaining > 0 ? ` … and ${remaining} more.` : "";
    const next = `${text}${shown === 0 ? " " : "; "}${item}`;
    if (next.length + tail.length + 1 > DIGEST_CHARS) break;
    text = next;
    shown += 1;
  }
  const hidden = items.length - shown;
  if (shown > 0) text += ".";
  if (hidden > 0) text += ` … and ${hidden} more.`;
  return text;
};

type ScopeTargetKind = AssessmentTarget["kind"];

/** Maps an engagement-scope rule to the assessment target it declares, if any. */
const scopeRuleTarget = (
  rule: string,
): { readonly kind: ScopeTargetKind; readonly value: string } | { readonly skip: string } => {
  let parsed: ReturnType<typeof parseScopeRule>;
  try {
    parsed = parseScopeRule(rule);
  } catch {
    return { skip: "The scope rule could not be parsed." };
  }
  switch (parsed.kind) {
    case "path":
      return { skip: "Local paths are not network targets." };
    case "url":
      return { kind: "asset", value: rule };
    case "cidr":
      return { kind: "cidr", value: rule };
    case "wildcard":
      // The bare suffix is not covered by the rule, so the target keeps the wildcard.
      return { kind: "root_domain", value: rule };
    case "host": {
      const host = parsed.host.replace(/^\[|\]$/g, "");
      if (/^[\d.]+$/.test(host) || host.includes(":")) return { kind: "ip", value: host };
      return { kind: host.split(".").length > 2 ? "subdomain" : "root_domain", value: host };
    }
  }
};

const sameModel = (left: ModelSelection, right: ModelSelection) =>
  left.instanceId === right.instanceId && left.model === right.model;

const validateChain = Effect.fn("AssessmentOperationsService.validateChain")(function* (
  name: "planner" | "worker",
  chain: ReadonlyArray<ModelSelection>,
  primary: ModelSelection | null | undefined,
) {
  if (chain.length > 4) return yield* invalid(`${name} fallback chain holds at most 4 models`);
  for (const [index, model] of chain.entries()) {
    if (primary !== null && primary !== undefined && sameModel(model, primary)) {
      return yield* invalid(`${name} fallback ${index + 1} repeats the primary model`);
    }
    if (chain.slice(0, index).some((earlier) => sameModel(earlier, model))) {
      return yield* invalid(`${name} fallback ${index + 1} repeats an earlier fallback`);
    }
  }
});

const mergeTags = (...lists: ReadonlyArray<ReadonlyArray<string>>) => {
  const tags = [...new Set(lists.flat().map((tag) => tag.trim()))].filter((tag) => tag.length > 0);
  return tags.length > 20 || tags.some((tag) => tag.length > 40)
    ? Effect.fail(invalid("an assessment holds at most 20 tags of 40 characters"))
    : Effect.succeed(tags);
};

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "assessment";

interface TemplateRow {
  readonly id: string;
  readonly project_id: string | null;
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly goal_template: string;
  readonly default_worker_slots: number;
  readonly default_tags_json: string;
  readonly revision: number;
  readonly builtin: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface PromptVersionRow {
  readonly assessment_id: string;
  readonly kind: AssessmentPromptKind;
  readonly version: number;
  readonly override_text: string;
  readonly created_at: string;
}

interface NodeRow {
  readonly id: string;
  readonly kind: string;
  readonly state: string;
  readonly payload_json: string;
  readonly priority: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface TargetRow {
  readonly id: string;
  readonly assessment_id: string;
  readonly kind: string;
  readonly value: string;
  readonly asset_id: string | null;
  readonly source: string;
  readonly reason: string;
  readonly created_at: string;
}

const toTemplate = (row: TemplateRow) =>
  decodeTemplate({
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    description: row.description,
    category: row.category,
    goalTemplate: row.goal_template,
    defaultWorkerSlots: row.default_worker_slots,
    defaultTags: parseJson(row.default_tags_json, []),
    revision: row.revision,
    builtin: row.builtin === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }).pipe(Effect.mapError(storageError));

const toPromptVersion = (row: PromptVersionRow) =>
  decodePromptVersion({
    assessmentId: row.assessment_id,
    kind: row.kind,
    version: row.version,
    overrideText: row.override_text,
    createdAt: row.created_at,
  }).pipe(Effect.mapError(storageError));

const nodeSummaryText = (payloadJson: string) => {
  const payload = parseJson<Record<string, unknown>>(payloadJson, {});
  return typeof payload.summary === "string"
    ? payload.summary
    : typeof payload.text === "string"
      ? payload.text
      : "";
};

const toDigest = (assessmentId: AssessmentId, row: NodeRow) => {
  const payload = parseJson<Record<string, unknown>>(row.payload_json, {});
  const count = (key: string) => (typeof payload[key] === "number" ? payload[key] : 0);
  return decodeDigest({
    id: row.id,
    assessmentId,
    summary: nodeSummaryText(row.payload_json),
    intentCount: count("intentCount"),
    factCount: count("factCount"),
    coversUntil: typeof payload.coversUntil === "string" ? payload.coversUntil : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }).pipe(Effect.mapError(storageError));
};

// Versions hold up to 32 KB of text each.
const PROMPT_VERSION_LIMIT = 20;
const EXPORT_NODE_LIMIT = 10_000;
/** Keeps an export inside one reasonable WebSocket message. */
const EXPORT_PAYLOAD_CHARS = 8_000_000;
const EXPORT_REPORT_LIMIT = 20;

/** Starting or resuming an archived assessment unarchives it, so nothing hidden ever runs. */
const WORKING: ReadonlySet<Assessment["status"]> = new Set(["queued", "running", "settling"]);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const assessments = yield* AssessmentService;
  const scope = yield* ScopeService.ScopeService;

  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const requireTemplate = Effect.fn("AssessmentOperationsService.requireTemplate")(function* (
    id: AssessmentTemplateId,
  ) {
    const rows = yield* withStorageErrors(
      sql<TemplateRow>`SELECT * FROM assessment_templates WHERE id = ${id}`,
    );
    if (rows[0] === undefined) return yield* new AssessmentError({ reason: "not-found" });
    return rows[0];
  });

  const listTemplates = Effect.fn("AssessmentOperationsService.listTemplates")(function* (
    input: AssessmentTemplateListInput,
  ) {
    const rows = yield* withStorageErrors(sql<TemplateRow>`SELECT * FROM assessment_templates
      WHERE project_id IS NULL OR project_id = ${input.projectId}
      ORDER BY builtin DESC, name, id`);
    return { templates: yield* Effect.forEach(rows, toTemplate) };
  }, NodeSqliteClient.readOnly);

  const getTemplate = Effect.fn("AssessmentOperationsService.getTemplate")(function* (
    id: AssessmentTemplateId,
  ) {
    return yield* toTemplate(yield* requireTemplate(id));
  }, NodeSqliteClient.readOnly);

  const createTemplate = Effect.fn("AssessmentOperationsService.createTemplate")(function* (
    input: AssessmentTemplateCreateInput,
  ) {
    const at = yield* now;
    const id = AssessmentTemplateId.make(yield* random.uuidV4());
    const tags = yield* mergeTags(input.defaultTags ?? []);
    return yield* withStorageErrors(
      Effect.gen(function* () {
        const projects = yield* sql`SELECT project_id FROM projection_projects
          WHERE project_id = ${input.projectId} AND deleted_at IS NULL`;
        if (projects.length === 0) return yield* new AssessmentError({ reason: "not-found" });
        yield* sql`INSERT INTO assessment_templates (
            id, project_id, name, description, category, goal_template, default_worker_slots,
            default_tags_json, builtin, created_at, updated_at
          ) VALUES (
            ${id}, ${input.projectId}, ${input.name}, ${input.description ?? ""}, ${input.category},
            ${input.goalTemplate}, ${input.defaultWorkerSlots ?? 3}, ${jsonText(tags)}, 0,
            ${at}, ${at}
          )`;
        return yield* toTemplate(yield* requireTemplate(id));
      }),
    );
  });

  const requireEditableTemplate = Effect.fn("AssessmentOperationsService.requireEditableTemplate")(
    function* (id: AssessmentTemplateId) {
      const row = yield* requireTemplate(id);
      if (row.builtin === 1) return yield* invalid("built-in templates cannot be changed");
      return row;
    },
  );

  const updateTemplate = Effect.fn("AssessmentOperationsService.updateTemplate")(function* (
    input: AssessmentTemplateUpdateInput,
  ) {
    const row = yield* requireEditableTemplate(input.id);
    const tags =
      input.defaultTags === undefined
        ? parseJson<string[]>(row.default_tags_json, [])
        : yield* mergeTags(input.defaultTags);
    const at = yield* now;
    yield* withStorageErrors(sql`UPDATE assessment_templates SET
        name = ${input.name ?? row.name},
        description = ${input.description ?? row.description},
        category = ${input.category ?? row.category},
        goal_template = ${input.goalTemplate ?? row.goal_template},
        default_worker_slots = ${input.defaultWorkerSlots ?? row.default_worker_slots},
        default_tags_json = ${jsonText(tags)},
        revision = revision + 1,
        updated_at = ${at}
      WHERE id = ${input.id}`);
    return yield* toTemplate(yield* requireTemplate(input.id));
  });

  const deleteTemplate = Effect.fn("AssessmentOperationsService.deleteTemplate")(function* (
    id: AssessmentTemplateId,
  ) {
    yield* requireEditableTemplate(id);
    yield* withStorageErrors(sql`DELETE FROM assessment_templates WHERE id = ${id}`);
  });

  const setClassification = Effect.fn("AssessmentOperationsService.setClassification")(function* (
    id: AssessmentId,
    category: string,
    tags: ReadonlyArray<string>,
  ) {
    const at = yield* now;
    yield* sql`UPDATE assessments SET category = ${category}, tags_json = ${jsonText(tags)},
      updated_at = ${at} WHERE id = ${id}`;
  });

  const projectTemplate = Effect.fn("AssessmentOperationsService.projectTemplate")(function* (
    projectId: ProjectId,
    id: AssessmentTemplateId,
  ) {
    const template = yield* toTemplate(yield* requireTemplate(id)).pipe(
      Effect.catchIf(
        (error) => error.reason === "not-found",
        () => Effect.succeed(null),
      ),
    );
    if (template === null || (template.projectId !== null && template.projectId !== projectId)) {
      return yield* invalid("its template no longer exists");
    }
    return template;
  });

  /** Refuses the whole list when one target is neither a scope rule nor inside one. */
  const scopedTargets = Effect.fn("AssessmentOperationsService.scopedTargets")(function* (
    projectId: ProjectId,
    values: ReadonlyArray<string>,
  ) {
    if (values.length === 0) return [];
    const engagement = yield* scope.get(projectId).pipe(Effect.mapError(storageError));
    const rules = new Set(engagement?.allowedTargets);
    return yield* Effect.forEach(values, (value) =>
      Effect.gen(function* () {
        if (!rules.has(value)) {
          const verdict = yield* scope.check(projectId, value).pipe(Effect.mapError(storageError));
          if (!verdict.allowed) {
            return yield* new AssessmentError({ reason: "out-of-scope", target: value });
          }
        }
        const target = scopeRuleTarget(value);
        // A host with a port is a valid target but not a scope rule.
        return "skip" in target ? { kind: "asset" as const, value } : target;
      }),
    );
  });

  const checkSchedule: AssessmentOperationsService["Service"]["checkSchedule"] = Effect.fn(
    "AssessmentOperationsService.checkSchedule",
  )(function* ({ projectId, assessment, stored }) {
    const template = yield* projectTemplate(projectId, assessment.templateId);
    const kept =
      stored?.templateId === assessment.templateId && stored.revision === assessment.revision;
    if (!kept && template.revision !== assessment.revision) {
      return yield* new AssessmentError({
        reason: "conflict",
        target: `the template is now at revision ${template.revision}`,
      });
    }
    yield* scopedTargets(projectId, assessment.targets);
  });

  const scheduledRunActive = Effect.fn("AssessmentOperationsService.scheduledRunActive")(function* (
    id: ScheduledTaskId,
  ) {
    const rows = yield* withStorageErrors(sql`SELECT 1 FROM assessments
      WHERE scheduled_task_id = ${id} AND deleted_at IS NULL
        AND status IN ('queued', 'running', 'settling') LIMIT 1`);
    return rows.length > 0;
  }, NodeSqliteClient.readOnly);

  const createFromTemplate: AssessmentOperationsService["Service"]["createFromTemplate"] =
    Effect.fn("AssessmentOperationsService.createFromTemplate")(function* (input) {
      const template = yield* projectTemplate(input.projectId, input.templateId);
      const targets = yield* scopedTargets(input.projectId, input.targets ?? []);
      const tags = yield* mergeTags(template.defaultTags, input.tags ?? []);
      const create: AssessmentCreateInput = {
        projectId: input.projectId,
        title: input.title,
        description: input.description,
        goal: input.goal ?? template.goalTemplate,
        workerSlots: input.workerSlots ?? template.defaultWorkerSlots,
        ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
        ...(input.deadlineAt === undefined ? {} : { deadlineAt: input.deadlineAt }),
      };
      const created = yield* withStorageErrors(
        sql.withTransaction(
          Effect.gen(function* () {
            const assessment = yield* assessments.create(create);
            yield* setClassification(assessment.id, template.category, tags);
            const at = yield* now;
            if (input.scheduledTaskId !== undefined) {
              yield* sql`UPDATE assessments SET scheduled_task_id = ${input.scheduledTaskId}
              WHERE id = ${assessment.id}`;
            }
            for (const target of targets) {
              yield* sql`INSERT INTO assessment_targets
                (id, assessment_id, kind, value, asset_id, source, reason, created_at)
              VALUES (${yield* random.uuidV4()}, ${assessment.id}, ${target.kind}, ${target.value},
                NULL, 'manual', 'Chosen when the assessment was created', ${at})
              ON CONFLICT(assessment_id, kind, value) DO NOTHING`;
            }
            return assessment;
          }),
        ),
      );
      return yield* assessments.get(created.id);
    });

  const inherit = Effect.fn("AssessmentOperationsService.inherit")(function* (
    input: AssessmentInheritInput,
  ) {
    const source = yield* assessments.get(input.sourceAssessmentId);
    const created = yield* withStorageErrors(
      sql.withTransaction(
        Effect.gen(function* () {
          // Created without a goal so the source's goal nodes are copied exactly once below.
          const assessment = yield* assessments.create({
            projectId: source.projectId,
            title: input.title,
            description: input.description,
            goal: "",
            workerSlots: Math.max(1, Math.min(8, source.workerSlots)),
          });
          const at = yield* now;
          const settings = yield* sql<{
            readonly goal: string;
            readonly category: string;
            readonly tags_json: string;
            readonly planner_model_json: string | null;
            readonly worker_model_json: string | null;
            readonly planner_fallback_json: string;
            readonly worker_fallback_json: string;
          }>`SELECT goal, category, tags_json, planner_model_json, worker_model_json,
              planner_fallback_json, worker_fallback_json
            FROM assessments WHERE id = ${source.id}`;
          const from = settings[0]!;
          yield* sql`UPDATE assessments SET
              goal = ${from.goal},
              category = ${from.category},
              tags_json = ${from.tags_json},
              planner_model_json = ${from.planner_model_json},
              worker_model_json = ${from.worker_model_json},
              planner_fallback_json = ${from.planner_fallback_json},
              worker_fallback_json = ${from.worker_fallback_json},
              updated_at = ${at}
            WHERE id = ${assessment.id}`;
          const nodes = yield* sql<NodeRow>`SELECT * FROM assessment_nodes
            WHERE assessment_id = ${source.id} AND kind IN ('goal', 'hint')
            ORDER BY created_at, id`;
          for (const node of nodes) {
            yield* sql`INSERT INTO assessment_nodes (
                id, assessment_id, kind, state, payload_json, priority,
                inherited_from_assessment_id, source_node_id, created_at, updated_at
              ) VALUES (
                ${yield* random.uuidV4()}, ${assessment.id}, ${node.kind}, 'active',
                ${node.payload_json}, ${node.priority}, ${source.id}, ${node.id}, ${at}, ${at}
              )`;
          }
          const targets = yield* sql<TargetRow>`SELECT * FROM assessment_targets
            WHERE assessment_id = ${source.id} ORDER BY created_at, id`;
          for (const target of targets) {
            yield* sql`INSERT INTO assessment_targets
                (id, assessment_id, kind, value, asset_id, source, reason, created_at)
              VALUES (${yield* random.uuidV4()}, ${assessment.id}, ${target.kind}, ${target.value},
                ${target.asset_id}, ${target.source}, ${target.reason}, ${at})
              ON CONFLICT(assessment_id, kind, value) DO NOTHING`;
          }
          const constraints = yield* sql<{
            readonly type: string;
            readonly text: string;
          }>`SELECT type, text FROM assessment_constraints
            WHERE assessment_id = ${source.id} ORDER BY created_at, id`;
          for (const constraint of constraints) {
            yield* sql`INSERT INTO assessment_constraints (id, assessment_id, type, text, created_at)
              VALUES (${yield* random.uuidV4()}, ${assessment.id}, ${constraint.type},
                ${constraint.text}, ${at})`;
          }
          return assessment;
        }),
      ),
    );
    return yield* assessments.get(created.id);
  });

  const updateTags = Effect.fn("AssessmentOperationsService.updateTags")(function* (
    input: AssessmentTagsUpdateInput,
  ) {
    const current = yield* assessments.get(input.assessmentId);
    const tags = yield* mergeTags(input.tags ?? current.tags ?? []);
    yield* withStorageErrors(
      setClassification(input.assessmentId, input.category ?? current.category ?? "other", tags),
    );
    return yield* assessments.get(input.assessmentId);
  });

  const listPromptVersions = Effect.fn("AssessmentOperationsService.listPromptVersions")(function* (
    input: AssessmentPromptVersionListInput,
  ) {
    yield* assessments.get(input.assessmentId);
    const rows =
      input.kind === undefined
        ? yield* withStorageErrors(sql<PromptVersionRow>`SELECT * FROM assessment_prompt_versions
              WHERE assessment_id = ${input.assessmentId} ORDER BY created_at DESC, kind, version DESC
              LIMIT ${PROMPT_VERSION_LIMIT}`)
        : yield* withStorageErrors(sql<PromptVersionRow>`SELECT * FROM assessment_prompt_versions
              WHERE assessment_id = ${input.assessmentId} AND kind = ${input.kind}
              ORDER BY version DESC LIMIT ${PROMPT_VERSION_LIMIT}`);
    return { versions: yield* Effect.forEach(rows, toPromptVersion) };
  }, NodeSqliteClient.readOnly);

  const findPromptVersion = (assessmentId: AssessmentId, kind: string, version?: number) =>
    withStorageErrors(
      version === undefined
        ? sql<PromptVersionRow>`SELECT * FROM assessment_prompt_versions
            WHERE assessment_id = ${assessmentId} AND kind = ${kind}
            ORDER BY version DESC LIMIT 1`
        : sql<PromptVersionRow>`SELECT * FROM assessment_prompt_versions
            WHERE assessment_id = ${assessmentId} AND kind = ${kind} AND version = ${version}`,
    ).pipe(Effect.map((rows) => rows[0]));

  const getPromptVersion = Effect.fn("AssessmentOperationsService.getPromptVersion")(function* (
    input: AssessmentPromptVersionGetInput,
  ) {
    yield* assessments.get(input.assessmentId);
    const row = yield* findPromptVersion(input.assessmentId, input.kind, input.version);
    if (row === undefined) {
      if (input.version !== undefined) return yield* new AssessmentError({ reason: "not-found" });
      return null;
    }
    return yield* toPromptVersion(row);
  }, NodeSqliteClient.readOnly);

  const upsertPromptVersion = Effect.fn("AssessmentOperationsService.upsertPromptVersion")(
    function* (input: AssessmentPromptVersionUpsertInput) {
      yield* assessments.get(input.assessmentId);
      const at = yield* now;
      const rows =
        yield* withStorageErrors(sql<PromptVersionRow>`INSERT INTO assessment_prompt_versions
          (assessment_id, kind, version, override_text, created_at)
        VALUES (${input.assessmentId}, ${input.kind}, (
          SELECT COALESCE(MAX(version), 0) + 1 FROM assessment_prompt_versions
          WHERE assessment_id = ${input.assessmentId} AND kind = ${input.kind}
        ), ${input.overrideText}, ${at})
        RETURNING *`);
      return yield* toPromptVersion(rows[0]!);
    },
  );

  const promptContext = Effect.fn("AssessmentOperationsService.promptContext")(function* (
    id: AssessmentId,
  ) {
    const targets = yield* assessments.listTargets(id);
    const constraints = yield* withStorageErrors(sql<{
      readonly id: string;
      readonly type: AssessmentConstraint["type"];
      readonly text: string;
      readonly created_at: string;
    }>`SELECT id, type, text, created_at FROM assessment_constraints
        WHERE assessment_id = ${id} ORDER BY created_at, id`);
    const todos = yield* withStorageErrors(sql<{
      readonly position: number;
      readonly text: string;
      readonly status: AssessmentTodo["status"];
    }>`SELECT position, text, status FROM assessment_todos
        WHERE assessment_id = ${id} ORDER BY position`);
    return {
      targets,
      constraints: constraints.map((row): AssessmentConstraint => ({
        id: row.id,
        assessmentId: id,
        type: row.type,
        text: row.text,
        createdAt: row.created_at,
      })),
      todos: todos.map((row): AssessmentTodo => ({
        position: row.position,
        text: row.text,
        status: row.status,
      })),
    };
  });

  const previewIntent = Effect.fn("AssessmentOperationsService.previewIntent")(function* (
    id: AssessmentId,
    intentId: string | undefined,
  ) {
    const rows =
      intentId === undefined
        ? yield* withStorageErrors(sql<NodeRow>`SELECT * FROM assessment_nodes
              WHERE assessment_id = ${id} AND kind = 'intent' AND state = 'open'
              ORDER BY priority DESC, id LIMIT 1`)
        : yield* withStorageErrors(sql<NodeRow>`SELECT * FROM assessment_nodes
              WHERE assessment_id = ${id} AND kind = 'intent' AND id = ${intentId}`);
    const row = rows[0];
    if (row === undefined) {
      if (intentId !== undefined) return yield* new AssessmentError({ reason: "not-found" });
      return {
        id: "preview-intent",
        kind: "intent" as const,
        state: "open",
        summary: "(Sample intent: the engine fills in the dispatched intent here.)",
        priority: 5,
        assetIds: [],
      };
    }
    const payload = parseJson<Record<string, unknown>>(row.payload_json, {});
    return yield* decodeSummary({
      id: row.id,
      kind: "intent",
      state: row.state,
      summary: nodeSummaryText(row.payload_json),
      priority: row.priority,
      assetIds: Array.isArray(payload.assetIds)
        ? payload.assetIds.filter((value) => typeof value === "string")
        : [],
    }).pipe(Effect.mapError(storageError));
  });

  const previewPrompt = Effect.fn("AssessmentOperationsService.previewPrompt")(function* (
    input: AssessmentPromptPreviewInput,
  ) {
    const overview = yield* assessments.overview(input.assessmentId);
    const context = yield* promptContext(input.assessmentId);
    const stored =
      input.overrideText === undefined
        ? yield* findPromptVersion(input.assessmentId, input.kind, input.version)
        : undefined;
    if (input.overrideText === undefined && input.version !== undefined && stored === undefined) {
      return yield* new AssessmentError({ reason: "not-found" });
    }
    const version = stored?.version ?? 0;
    const additions = {
      ...(yield* assessments.promptAdditions(input.assessmentId, input.kind)),
      override: { text: input.overrideText ?? stored?.override_text ?? "", version },
    };
    const prompt =
      input.kind === "planner"
        ? buildPlannerPrompt({
            overview,
            targets: context.targets,
            constraints: context.constraints,
            todos: context.todos,
            round: overview.assessment.plannerRound + 1,
            additions,
          })
        : buildWorkerPrompt({
            assessment: overview.assessment,
            intent: yield* previewIntent(input.assessmentId, input.intentId),
            targets: context.targets,
            hints: overview.hints,
            constraints: context.constraints,
            todos: context.todos,
            additions,
          });
    return { assessmentId: input.assessmentId, kind: input.kind, version, prompt };
  }, NodeSqliteClient.readOnly);

  const fallbacksOf = (assessment: Assessment) =>
    decodeFallbacks({
      assessmentId: assessment.id,
      planner: assessment.plannerFallbackModels ?? [],
      worker: assessment.workerFallbackModels ?? [],
    }).pipe(Effect.mapError(storageError));

  const getFallbacks = Effect.fn("AssessmentOperationsService.getFallbacks")(function* (
    id: AssessmentId,
  ) {
    return yield* fallbacksOf(yield* assessments.get(id));
  });

  const updateFallbacks = Effect.fn("AssessmentOperationsService.updateFallbacks")(function* (
    input: AssessmentFallbacksUpdateInput,
  ) {
    const current = yield* assessments.get(input.assessmentId);
    const planner = input.planner ?? current.plannerFallbackModels ?? [];
    const worker = input.worker ?? current.workerFallbackModels ?? [];
    yield* validateChain("planner", planner, current.plannerModelSelection);
    yield* validateChain("worker", worker, current.workerModelSelection);
    const plannerJson = yield* withStorageErrors(encodeModels(planner));
    const workerJson = yield* withStorageErrors(encodeModels(worker));
    const at = yield* now;
    yield* withStorageErrors(sql`UPDATE assessments SET planner_fallback_json = ${plannerJson},
      worker_fallback_json = ${workerJson}, updated_at = ${at} WHERE id = ${input.assessmentId}`);
    return yield* fallbacksOf(yield* assessments.get(input.assessmentId));
  });

  const archive = Effect.fn("AssessmentOperationsService.archive")(function* (
    input: AssessmentArchiveInput,
  ) {
    const current = yield* assessments.get(input.assessmentId);
    if (input.archived && WORKING.has(current.status)) {
      return yield* new AssessmentError({
        reason: "conflict",
        target: "stop or pause it before archiving",
      });
    }
    const at = yield* now;
    yield* withStorageErrors(
      input.archived
        ? sql`UPDATE assessments SET archived_at = COALESCE(archived_at, ${at}), updated_at = ${at}
            WHERE id = ${input.assessmentId}`
        : sql`UPDATE assessments SET archived_at = NULL, updated_at = ${at}
            WHERE id = ${input.assessmentId}`,
    );
    return yield* assessments.get(input.assessmentId);
  });

  const exportAssessment = Effect.fn("AssessmentOperationsService.exportAssessment")(function* (
    id: AssessmentId,
  ) {
    const assessment = yield* assessments.get(id);
    const coverage = yield* assessments.coverage(id);
    const context = yield* promptContext(id);
    const nodes = yield* withStorageErrors(sql<NodeRow>`SELECT * FROM assessment_nodes
      WHERE assessment_id = ${id} ORDER BY created_at, id LIMIT ${EXPORT_NODE_LIMIT + 1}`);
    const reports = yield* withStorageErrors(sql<{
      readonly id: string;
      readonly format: string;
      readonly filename: string;
      readonly size: number;
      readonly created_at: string;
    }>`SELECT id, format, filename, length(content) AS size, created_at FROM assessment_reports
      WHERE assessment_id = ${id} ORDER BY created_at DESC, id DESC LIMIT ${EXPORT_REPORT_LIMIT}`);
    const exportedAt = yield* now;
    let chars = 0;
    const fits = nodes.slice(0, EXPORT_NODE_LIMIT).filter((node) => {
      chars += node.payload_json.length;
      return chars <= EXPORT_PAYLOAD_CHARS;
    });
    const truncated = fits.length < nodes.length;
    const kept = fits.map((node) => ({
      id: node.id,
      state: node.state,
      priority: node.priority,
      payload: parseJson<unknown>(node.payload_json, {}),
      createdAt: node.created_at,
      updatedAt: node.updated_at,
    }));
    const ofKind = (kind: string) => kept.filter((_, index) => fits[index]!.kind === kind);
    const document = {
      format: "t3-assessment-export",
      version: 1,
      exportedAt,
      assessment,
      goals: ofKind("goal"),
      intents: ofKind("intent"),
      facts: ofKind("fact"),
      findings: ofKind("finding"),
      hints: ofKind("hint"),
      digests: ofKind("digest"),
      targets: context.targets,
      constraints: context.constraints,
      todos: context.todos,
      coverage: { counts: coverage.counts, entries: coverage.entries },
      reports: reports.map((report) => ({
        id: report.id,
        format: report.format,
        filename: report.filename,
        size: report.size,
        createdAt: report.created_at,
      })),
      truncated,
    };
    return {
      assessmentId: id,
      filename: `assessment-${slug(assessment.title)}-${exportedAt.slice(0, 10)}.json`,
      content: prettyJson(document),
      truncated,
    };
  }, NodeSqliteClient.readOnly);

  const digestRows = (id: AssessmentId) =>
    withStorageErrors(sql<NodeRow>`SELECT * FROM assessment_nodes
      WHERE assessment_id = ${id} AND kind = 'digest' ORDER BY updated_at DESC, id`);

  const listDigests = Effect.fn("AssessmentOperationsService.listDigests")(function* (
    id: AssessmentId,
  ) {
    yield* assessments.get(id);
    const rows = yield* digestRows(id);
    return { digests: yield* Effect.forEach(rows, (row) => toDigest(id, row)) };
  }, NodeSqliteClient.readOnly);

  const refreshDigest = Effect.fn("AssessmentOperationsService.refreshDigest")(function* (
    id: AssessmentId,
  ) {
    yield* assessments.get(id);
    // "Cold" is whatever has aged out of the planner overview's recent windows.
    const intents = yield* withStorageErrors(sql<NodeRow>`SELECT * FROM assessment_nodes
      WHERE assessment_id = ${id} AND kind = 'intent' AND state IN ('done', 'blocked', 'cancelled')
      ORDER BY updated_at DESC, id LIMIT -1 OFFSET ${PROMPT_LIMITS.recentDoneIntents}`);
    const facts = yield* withStorageErrors(sql<NodeRow>`SELECT * FROM assessment_nodes
      WHERE assessment_id = ${id} AND kind = 'fact' AND state = 'confirmed'
      ORDER BY created_at DESC, id LIMIT -1 OFFSET ${PROMPT_LIMITS.recentFacts}`);
    const existing = (yield* digestRows(id)).find((row) => row.state === "active");
    if (intents.length === 0 && facts.length === 0) {
      return { digest: existing === undefined ? null : yield* toDigest(id, existing) };
    }
    const summary = buildDigestParagraph(
      intents.map((row) => ({ state: row.state, summary: nodeSummaryText(row.payload_json) })),
      facts.map((row) => ({ summary: nodeSummaryText(row.payload_json) })),
    );
    const coversUntil =
      [...intents.map((row) => row.updated_at), ...facts.map((row) => row.created_at)]
        .toSorted()
        .at(-1) ?? null;
    const payload = jsonText({
      summary,
      intentCount: intents.length,
      factCount: facts.length,
      coversUntil,
    });
    const at = yield* now;
    const digestId = existing?.id ?? (yield* random.uuidV4());
    yield* withStorageErrors(
      existing === undefined
        ? sql`INSERT INTO assessment_nodes
            (id, assessment_id, kind, state, payload_json, priority, created_at, updated_at)
            VALUES (${digestId}, ${id}, 'digest', 'active', ${payload}, 0, ${at}, ${at})`
        : sql`UPDATE assessment_nodes SET payload_json = ${payload}, updated_at = ${at}
            WHERE id = ${digestId}`,
    );
    const rows = yield* withStorageErrors(
      sql<NodeRow>`SELECT * FROM assessment_nodes WHERE id = ${digestId}`,
    );
    return { digest: yield* toDigest(id, rows[0]!) };
  });

  const syncScope = Effect.fn("AssessmentOperationsService.syncScope")(function* (
    id: AssessmentId,
  ) {
    const assessment = yield* assessments.get(id);
    const engagement = yield* scope.get(assessment.projectId).pipe(Effect.mapError(storageError));
    if (engagement === null) {
      return { assessmentId: id, configured: false, added: [], skipped: [] };
    }
    const skipped: Array<{ rule: string; reason: string }> = [];
    const at = yield* now;
    const addedIds = yield* withStorageErrors(
      sql.withTransaction(
        Effect.gen(function* () {
          const ids: string[] = [];
          for (const rule of engagement.allowedTargets) {
            const target = scopeRuleTarget(rule);
            if ("skip" in target) {
              skipped.push({ rule, reason: target.skip });
              continue;
            }
            const rows = yield* sql<{ readonly id: string }>`INSERT INTO assessment_targets
                (id, assessment_id, kind, value, asset_id, source, reason, created_at)
              VALUES (${yield* random.uuidV4()}, ${id}, ${target.kind}, ${target.value}, NULL,
                'auto', ${`Engagement scope rule ${rule}`}, ${at})
              ON CONFLICT(assessment_id, kind, value) DO NOTHING
              RETURNING id`;
            if (rows[0] === undefined) {
              skipped.push({ rule, reason: "Already an assessment target." });
            } else {
              ids.push(rows[0].id);
            }
          }
          return ids;
        }),
      ),
    );
    const targets = yield* assessments.listTargets(id);
    return {
      assessmentId: id,
      configured: true,
      added: addedIds.flatMap((addedId) => targets.filter((target) => target.id === addedId)),
      skipped,
    };
  });

  return AssessmentOperationsService.of({
    listTemplates,
    getTemplate,
    createTemplate,
    updateTemplate,
    deleteTemplate,
    createFromTemplate,
    checkSchedule,
    scheduledRunActive,
    inherit,
    updateTags,
    listPromptVersions,
    getPromptVersion,
    upsertPromptVersion,
    previewPrompt,
    getFallbacks,
    updateFallbacks,
    archive,
    exportAssessment,
    listDigests,
    refreshDigest,
    syncScope,
  });
});

export const layer = Layer.effect(AssessmentOperationsService, make);
