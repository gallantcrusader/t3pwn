import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  AssessmentCategory,
  AssessmentFallbackModels,
  AssessmentId,
  AssessmentTags,
  AssessmentTarget,
} from "./assessment.ts";
import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

const WorkerSlots = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }));
const Title = TrimmedNonEmptyString.check(Schema.isMaxLength(300));
const LongText = Schema.String.check(Schema.isMaxLength(32_000));
const nodeId = TrimmedNonEmptyString.check(Schema.isMaxLength(200));

// Templates

export const AssessmentTemplateId = TrimmedNonEmptyString.pipe(
  Schema.brand("AssessmentTemplateId"),
);
export type AssessmentTemplateId = typeof AssessmentTemplateId.Type;

const TemplateName = TrimmedNonEmptyString.check(Schema.isMaxLength(200));

export const AssessmentTemplate = Schema.Struct({
  id: AssessmentTemplateId,
  /** Null for a built-in template every project can use. */
  projectId: Schema.NullOr(ProjectId),
  name: TemplateName,
  description: Schema.String,
  category: AssessmentCategory,
  goalTemplate: Schema.String,
  defaultWorkerSlots: WorkerSlots,
  defaultTags: AssessmentTags,
  /** Counts from 1; every edit adds one. */
  revision: PositiveInt.pipe(Schema.withDecodingDefault(Effect.succeed(1))),
  builtin: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type AssessmentTemplate = typeof AssessmentTemplate.Type;

/**
 * Seeded by migration 150; built-in templates cannot be edited or deleted. A change here
 * reaches only new databases unless a later migration applies it.
 */
export const ASSESSMENT_BUILTIN_TEMPLATES = [
  {
    id: "builtin-web-application",
    name: "Web application",
    description: "Authenticated and unauthenticated testing of a browser-facing web application.",
    category: "web",
    goalTemplate:
      "Assess the web application for exploitable vulnerabilities: authentication and session handling, access control (IDOR, privilege escalation), injection (SQL, command, template), XSS, SSRF, file upload and business-logic flaws. Prove each finding with reproducible evidence.",
    defaultWorkerSlots: 3,
    defaultTags: ["web", "owasp-top-10"],
  },
  {
    id: "builtin-api-service",
    name: "API service",
    description: "REST, GraphQL or RPC API testing against its documented and discovered surface.",
    category: "api",
    goalTemplate:
      "Assess the API for exploitable vulnerabilities: broken object and function level authorization, authentication weaknesses, mass assignment, injection, excessive data exposure, rate-limit and resource-consumption gaps. Map every endpoint first and prove each finding with requests and responses.",
    defaultWorkerSlots: 3,
    defaultTags: ["api", "owasp-api-top-10"],
  },
  {
    id: "builtin-network-internal",
    name: "Network / internal",
    description: "Host and service discovery with vulnerability validation inside a network range.",
    category: "network",
    goalTemplate:
      "Enumerate hosts and services in scope, identify exposed and outdated services, weak or default credentials and misconfigurations, and validate exploitable paths without destructive or denial-of-service actions.",
    defaultWorkerSlots: 4,
    defaultTags: ["network", "internal"],
  },
  {
    id: "builtin-cloud",
    name: "Cloud",
    description: "Cloud account and workload review: identity, storage, network exposure.",
    category: "cloud",
    goalTemplate:
      "Assess the cloud environment for exploitable misconfigurations: overly permissive identities and roles, public storage, exposed management endpoints, metadata-service abuse paths and secrets in code or configuration. Prove each finding with the exact resource and access it grants.",
    defaultWorkerSlots: 3,
    defaultTags: ["cloud"],
  },
] as const satisfies ReadonlyArray<{
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly category: AssessmentCategory;
  readonly goalTemplate: string;
  readonly defaultWorkerSlots: number;
  readonly defaultTags: ReadonlyArray<string>;
}>;

export const AssessmentTemplateListInput = Schema.Struct({ projectId: ProjectId });
export type AssessmentTemplateListInput = typeof AssessmentTemplateListInput.Type;

export const AssessmentTemplateListResult = Schema.Struct({
  templates: Schema.Array(AssessmentTemplate),
});
export type AssessmentTemplateListResult = typeof AssessmentTemplateListResult.Type;

export const AssessmentTemplateKey = Schema.Struct({ id: AssessmentTemplateId });
export type AssessmentTemplateKey = typeof AssessmentTemplateKey.Type;

export const AssessmentTemplateCreateInput = Schema.Struct({
  projectId: ProjectId,
  name: TemplateName,
  description: Schema.optional(LongText),
  category: AssessmentCategory,
  goalTemplate: LongText,
  defaultWorkerSlots: Schema.optional(WorkerSlots),
  defaultTags: Schema.optional(AssessmentTags),
});
export type AssessmentTemplateCreateInput = typeof AssessmentTemplateCreateInput.Type;

export const AssessmentTemplateUpdateInput = Schema.Struct({
  id: AssessmentTemplateId,
  name: Schema.optional(TemplateName),
  description: Schema.optional(LongText),
  category: Schema.optional(AssessmentCategory),
  goalTemplate: Schema.optional(LongText),
  defaultWorkerSlots: Schema.optional(WorkerSlots),
  defaultTags: Schema.optional(AssessmentTags),
});
export type AssessmentTemplateUpdateInput = typeof AssessmentTemplateUpdateInput.Type;

// Creating from a template or an earlier assessment

/**
 * Each target is an engagement scope rule or falls inside one; anything else is refused and
 * nothing is created.
 */
const ScopedTargets = Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(2_048))).check(
  Schema.isMaxLength(100),
);

/** What a scheduled task needs to start an assessment; the task's prompt is the goal. */
export const ScheduledAssessment = Schema.Struct({
  templateId: AssessmentTemplateId,
  /** The template revision the goal was written from. */
  revision: PositiveInt,
  targets: ScopedTargets.check(Schema.isMinLength(1)),
});
export type ScheduledAssessment = typeof ScheduledAssessment.Type;

export const AssessmentCreateFromTemplateInput = Schema.Struct({
  templateId: AssessmentTemplateId,
  projectId: ProjectId,
  title: Title,
  description: LongText,
  /** Replaces the template's goal text. */
  goal: Schema.optional(LongText),
  workerSlots: Schema.optional(WorkerSlots),
  /** Added to the template's default tags. */
  tags: Schema.optional(AssessmentTags),
  targets: Schema.optional(ScopedTargets),
  modelSelection: Schema.optional(ModelSelection),
  deadlineAt: Schema.optional(IsoDateTime),
});
export type AssessmentCreateFromTemplateInput = typeof AssessmentCreateFromTemplateInput.Type;

/** Copies goals, targets, constraints, hints, tags, category and model settings. */
export const AssessmentInheritInput = Schema.Struct({
  sourceAssessmentId: AssessmentId,
  title: Title,
  description: LongText,
});
export type AssessmentInheritInput = typeof AssessmentInheritInput.Type;

export const AssessmentTagsUpdateInput = Schema.Struct({
  assessmentId: AssessmentId,
  tags: Schema.optional(AssessmentTags),
  category: Schema.optional(AssessmentCategory),
});
export type AssessmentTagsUpdateInput = typeof AssessmentTagsUpdateInput.Type;

// Prompt overrides

export const AssessmentPromptKind = Schema.Literals(["planner", "worker"]);
export type AssessmentPromptKind = typeof AssessmentPromptKind.Type;

export const AssessmentPromptOverrideText = Schema.String.check(Schema.isMaxLength(32_000));

export const AssessmentPromptVersion = Schema.Struct({
  assessmentId: AssessmentId,
  kind: AssessmentPromptKind,
  /** Counts from 1 per assessment and kind; every save adds a version. */
  version: PositiveInt,
  /** Empty text clears the override from this version on. */
  overrideText: AssessmentPromptOverrideText,
  createdAt: IsoDateTime,
});
export type AssessmentPromptVersion = typeof AssessmentPromptVersion.Type;

export const AssessmentPromptVersionListInput = Schema.Struct({
  assessmentId: AssessmentId,
  kind: Schema.optional(AssessmentPromptKind),
});
export type AssessmentPromptVersionListInput = typeof AssessmentPromptVersionListInput.Type;

export const AssessmentPromptVersionListResult = Schema.Struct({
  versions: Schema.Array(AssessmentPromptVersion),
});
export type AssessmentPromptVersionListResult = typeof AssessmentPromptVersionListResult.Type;

export const AssessmentPromptVersionGetInput = Schema.Struct({
  assessmentId: AssessmentId,
  kind: AssessmentPromptKind,
  /** Omit for the latest version. */
  version: Schema.optional(PositiveInt),
});
export type AssessmentPromptVersionGetInput = typeof AssessmentPromptVersionGetInput.Type;

/** Null when the assessment has no override of that kind yet. */
export const AssessmentPromptVersionGetResult = Schema.NullOr(AssessmentPromptVersion);
export type AssessmentPromptVersionGetResult = typeof AssessmentPromptVersionGetResult.Type;

export const AssessmentPromptVersionUpsertInput = Schema.Struct({
  assessmentId: AssessmentId,
  kind: AssessmentPromptKind,
  overrideText: AssessmentPromptOverrideText,
});
export type AssessmentPromptVersionUpsertInput = typeof AssessmentPromptVersionUpsertInput.Type;

export const AssessmentPromptPreviewInput = Schema.Struct({
  assessmentId: AssessmentId,
  kind: AssessmentPromptKind,
  /** Previews unsaved text. Otherwise the stored `version`, or the latest, applies. */
  overrideText: Schema.optional(AssessmentPromptOverrideText),
  version: Schema.optional(PositiveInt),
  /** Worker previews use this intent, else the first open intent, else a sample. */
  intentId: Schema.optional(nodeId),
});
export type AssessmentPromptPreviewInput = typeof AssessmentPromptPreviewInput.Type;

export const AssessmentPromptPreviewResult = Schema.Struct({
  assessmentId: AssessmentId,
  kind: AssessmentPromptKind,
  /** The stored version applied; 0 when none is stored or unsaved text was previewed. */
  version: NonNegativeInt,
  prompt: Schema.String,
});
export type AssessmentPromptPreviewResult = typeof AssessmentPromptPreviewResult.Type;

// Fallback model chains

export const AssessmentFallbacks = Schema.Struct({
  assessmentId: AssessmentId,
  planner: AssessmentFallbackModels,
  worker: AssessmentFallbackModels,
});
export type AssessmentFallbacks = typeof AssessmentFallbacks.Type;

export const AssessmentFallbacksUpdateInput = Schema.Struct({
  assessmentId: AssessmentId,
  planner: Schema.optional(AssessmentFallbackModels),
  worker: Schema.optional(AssessmentFallbackModels),
});
export type AssessmentFallbacksUpdateInput = typeof AssessmentFallbacksUpdateInput.Type;

// Archive and export

export const AssessmentArchiveInput = Schema.Struct({
  assessmentId: AssessmentId,
  /** False unarchives. */
  archived: Schema.Boolean,
});
export type AssessmentArchiveInput = typeof AssessmentArchiveInput.Type;

export const AssessmentExportInput = Schema.Struct({ assessmentId: AssessmentId });
export type AssessmentExportInput = typeof AssessmentExportInput.Type;

export const AssessmentExportResult = Schema.Struct({
  assessmentId: AssessmentId,
  filename: TrimmedNonEmptyString,
  /** JSON document. */
  content: Schema.String,
  /** True when the assessment held more than one export carries. */
  truncated: Schema.optionalKey(Schema.Boolean),
});
export type AssessmentExportResult = typeof AssessmentExportResult.Type;

// Cold-graph digests

export const AssessmentDigest = Schema.Struct({
  id: TrimmedNonEmptyString,
  assessmentId: AssessmentId,
  summary: Schema.String,
  intentCount: NonNegativeInt,
  factCount: NonNegativeInt,
  /** Newest node the digest covers; later nodes are still in the live overview. */
  coversUntil: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type AssessmentDigest = typeof AssessmentDigest.Type;

export const AssessmentDigestListInput = Schema.Struct({ assessmentId: AssessmentId });
export type AssessmentDigestListInput = typeof AssessmentDigestListInput.Type;

export const AssessmentDigestListResult = Schema.Struct({
  digests: Schema.Array(AssessmentDigest),
});
export type AssessmentDigestListResult = typeof AssessmentDigestListResult.Type;

export const AssessmentDigestRefreshInput = Schema.Struct({ assessmentId: AssessmentId });
export type AssessmentDigestRefreshInput = typeof AssessmentDigestRefreshInput.Type;

/** Null when nothing has aged out of the overview's recent window yet. */
export const AssessmentDigestRefreshResult = Schema.Struct({
  digest: Schema.NullOr(AssessmentDigest),
});
export type AssessmentDigestRefreshResult = typeof AssessmentDigestRefreshResult.Type;

// Engagement scope sync

export const AssessmentScopeSyncInput = Schema.Struct({ assessmentId: AssessmentId });
export type AssessmentScopeSyncInput = typeof AssessmentScopeSyncInput.Type;

export const AssessmentScopeSyncResult = Schema.Struct({
  assessmentId: AssessmentId,
  /** False when the project has no engagement scope. */
  configured: Schema.Boolean,
  added: Schema.Array(AssessmentTarget),
  skipped: Schema.Array(
    Schema.Struct({
      rule: Schema.String,
      reason: Schema.String,
    }),
  ),
});
export type AssessmentScopeSyncResult = typeof AssessmentScopeSyncResult.Type;
