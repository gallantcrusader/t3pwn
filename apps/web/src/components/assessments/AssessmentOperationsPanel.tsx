import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { Assessment, AssessmentCategory, AssessmentId } from "@t3tools/contracts/assessment";
import type { AssessmentPromptKind } from "@t3tools/contracts/assessmentOperations";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ToolPolicyRuleId } from "@t3tools/contracts/toolPolicy";
import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { assessmentOperationsEnvironment } from "../../state/assessmentOperations";
import {
  policyCreateRule,
  policyDeleteRule,
  policyRules,
  policyUpdateRule,
} from "../../state/policy";
import { useEnvironmentQuery } from "../../state/query";
import { useClientSettings } from "../../hooks/useSettings";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { ToggleGroup, Toggle } from "../ui/toggle-group";
import {
  CATEGORIES,
  CATEGORY_LABELS,
  downloadText,
  modelOptionKey,
  type ModelOption,
  parseTags,
  PickerField,
  useModelSelection,
  useReportedCommand,
} from "./assessmentFields";

const MAX_FALLBACKS = 4;

interface PanelProps {
  readonly project: EnvironmentProject;
  readonly assessment: Assessment;
  readonly onChanged: () => void;
}

export function AssessmentOperationsPanel({
  project,
  assessment,
  onChanged,
  onInherited,
}: PanelProps & { readonly onInherited: (id: AssessmentId) => void }) {
  const gt = useGT();
  const key = assessment.id;
  return (
    <section className="mt-3 divide-y rounded-lg border">
      <Section title={gt`Tool policy`}>
        <AssessmentPolicySection project={project} assessment={assessment} />
      </Section>
      <Section title={gt`Tags and category`}>
        <TagsForm
          // Re-seeds the form when a save or another client changes the stored values.
          key={`${key}:${assessment.category}:${assessment.tags?.join()}`}
          project={project}
          assessment={assessment}
          onChanged={onChanged}
        />
      </Section>
      <Section title={gt`Custom instructions`}>
        <PromptForm key={key} project={project} assessment={assessment} onChanged={onChanged} />
      </Section>
      <Section title={gt`Fallback models`}>
        <FallbacksForm project={project} assessment={assessment} onChanged={onChanged} />
      </Section>
      <Section title={gt`Earlier history`}>
        <Digests project={project} assessment={assessment} />
      </Section>
      <Section title={gt`Start a follow-up`}>
        <InheritForm
          key={key}
          project={project}
          assessment={assessment}
          onChanged={onChanged}
          onInherited={onInherited}
        />
      </Section>
    </section>
  );
}

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  // Closed sections stay unmounted, so their queries run only when someone looks.
  return (
    <Collapsible>
      <CollapsibleTrigger className="flex w-full items-center justify-between px-3 py-2 text-left text-sm font-medium">
        {title}
        <ChevronDownIcon className="size-4 text-muted-foreground" />
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="space-y-3 px-3 pb-3">{children}</div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function AssessmentPolicySection({
  project,
  assessment,
}: {
  readonly project: EnvironmentProject;
  readonly assessment: Assessment;
}) {
  const gt = useGT();
  const environmentId = project.environmentId;
  const localAtom = policyRules({
    environmentId,
    input: { assessmentId: assessment.id },
  });
  const projectAtom = policyRules({
    environmentId,
    input: { projectId: project.id },
  });
  const local = AsyncResult.getOrElse(useAtomValue(localAtom), () => null);
  const inherited = AsyncResult.getOrElse(useAtomValue(projectAtom), () => null);
  const refreshLocal = useAtomRefresh(localAtom);
  const addRule = useReportedCommand(policyCreateRule, gt`Could not add the policy rule`);
  const updateRule = useReportedCommand(policyUpdateRule, gt`Could not update the policy rule`);
  const deleteRule = useReportedCommand(policyDeleteRule, gt`Could not delete the policy rule`);
  const canEdit = useAtomValue(policyCreateRule.permissionAtom(environmentId));
  const [pattern, setPattern] = useState("");
  const [action, setAction] = useState<"allow" | "deny" | "ask">("ask");
  const [pending, setPending] = useState(false);
  const add = async () => {
    const toolPattern = pattern.trim();
    if (toolPattern.length === 0 || pending) return;
    setPending(true);
    const result = await addRule({
      environmentId,
      input: {
        assessmentId: assessment.id,
        toolPattern,
        action,
        priority: 0,
      },
    });
    setPending(false);
    if (result !== null) {
      setPattern("");
      refreshLocal();
    }
  };
  const toggle = async (id: string, enabled: boolean) => {
    setPending(true);
    const result = await updateRule({
      environmentId,
      input: { id: ToolPolicyRuleId.make(id), enabled },
    });
    setPending(false);
    if (result !== null) refreshLocal();
  };
  const remove = async (id: string) => {
    setPending(true);
    const result = await deleteRule({
      environmentId,
      input: { id: ToolPolicyRuleId.make(id) },
    });
    setPending(false);
    if (result !== null) refreshLocal();
  };
  const actions: ReadonlyArray<{ value: "allow" | "deny" | "ask"; label: string }> = [
    { value: "allow", label: "allow" },
    { value: "deny", label: "deny" },
    { value: "ask", label: "ask" },
  ];
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        <T>
          Rules here apply only to this assessment and are checked before project and global rules.
        </T>
      </p>
      {canEdit ? (
        <div className="flex flex-wrap items-end gap-2">
          <Input
            value={pattern}
            onChange={(event) => setPattern(event.target.value)}
            placeholder={gt`Bash(git push*) or assessment_*`}
            className="min-w-56 flex-1"
          />
          <Select
            value={action}
            onValueChange={(value) => {
              if (value === "allow" || value === "deny" || value === "ask") setAction(value);
            }}
            items={actions}
          >
            <SelectTrigger aria-label={gt`Policy action`} className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {actions.map((entry) => (
                <SelectItem key={entry.value} value={entry.value}>
                  {entry.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Button
            size="compact"
            disabled={pending || pattern.trim().length === 0}
            onClick={() => void add()}
          >
            {gt`Add rule`}
          </Button>
        </div>
      ) : null}
      {local === null ? (
        <p className="text-xs text-muted-foreground">
          <T>Loading assessment rules…</T>
        </p>
      ) : local.rules.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No assessment-specific rules.</T>
        </p>
      ) : (
        <ul className="space-y-1">
          {local.rules.map((rule) => (
            <li
              key={rule.id}
              className="flex flex-wrap items-center gap-2 rounded border p-2 text-xs"
            >
              <span className="min-w-0 flex-1 break-all font-mono">
                {rule.toolPattern} → {rule.action}
                {rule.enabled ? "" : gt` (disabled)`}
              </span>
              {canEdit ? (
                <>
                  <Button
                    variant="outline"
                    size="compact"
                    disabled={pending}
                    onClick={() => void toggle(rule.id, !rule.enabled)}
                  >
                    {rule.enabled ? gt`Disable` : gt`Enable`}
                  </Button>
                  <Button
                    variant="ghost"
                    size="compact"
                    disabled={pending}
                    onClick={() => void remove(rule.id)}
                  >
                    <T>Delete</T>
                  </Button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {inherited !== null && inherited.rules.length > 0 ? (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">
            {gt`Inherited project rules (${inherited.rules.length})`}
          </summary>
          <ul className="mt-1 space-y-1">
            {inherited.rules.map((rule) => (
              <li key={rule.id} className="font-mono">
                {rule.toolPattern} → {rule.action}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function TagsForm({ project, assessment, onChanged }: PanelProps) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId } = project;
  const [tags, setTags] = useState(assessment.tags?.join(", ") ?? "");
  const [category, setCategory] = useState<AssessmentCategory>(assessment.category ?? "other");
  const [pending, setPending] = useState(false);
  const save = useReportedCommand(
    assessmentOperationsEnvironment.updateTags,
    gt`Could not save the tags`,
  );
  const canEdit = useAtomValue(
    assessmentOperationsEnvironment.updateTags.permissionAtom(environmentId),
  );
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="w-40">
        <PickerField
          label={gt`Category`}
          value={category}
          disabled={pending || !canEdit}
          options={CATEGORIES.map((value) => ({ value, label: messages(CATEGORY_LABELS[value]) }))}
          onChange={(value) => setCategory(value as AssessmentCategory)}
        />
      </div>
      <label className="block min-w-48 flex-1 space-y-1">
        <span className="text-sm">
          <T>Tags, separated by commas</T>
        </span>
        <Input
          value={tags}
          disabled={pending || !canEdit}
          onChange={(event) => setTags(event.target.value)}
        />
      </label>
      <Button
        disabled={pending || !canEdit}
        onClick={async () => {
          setPending(true);
          const saved = await save({
            environmentId,
            input: { assessmentId: assessment.id, category, tags: parseTags(tags) },
          });
          setPending(false);
          if (saved !== null) onChanged();
        }}
      >
        <T>Save tags</T>
      </Button>
    </div>
  );
}

function PromptForm({ project, assessment }: PanelProps) {
  const gt = useGT();
  const { environmentId } = project;
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [kind, setKind] = useState<AssessmentPromptKind>("planner");
  const query = useEnvironmentQuery(
    assessmentOperationsEnvironment.promptVersions({
      environmentId,
      input: { assessmentId: assessment.id, kind },
    }),
  );
  const versions = query.data?.versions ?? [];
  const latest = versions[0];
  // Null shows the saved text, so a refresh or a switch of kind never shows stale edits.
  const [draft, setDraft] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const text = draft ?? latest?.overrideText ?? "";
  const save = useReportedCommand(
    assessmentOperationsEnvironment.upsertPrompt,
    gt`Could not save the instructions`,
  );
  const runPreview = useReportedCommand(
    assessmentOperationsEnvironment.previewPrompt,
    gt`Could not preview the prompt`,
  );
  const canEdit = useAtomValue(
    assessmentOperationsEnvironment.upsertPrompt.permissionAtom(environmentId),
  );
  return (
    <>
      <p className="text-sm text-muted-foreground">
        <T>
          Added to every planner or worker prompt from the next round on. Each save keeps the
          earlier versions.
        </T>
      </p>
      <ToggleGroup
        aria-label={gt`Which prompt`}
        value={[kind]}
        onValueChange={(values) => {
          const next = values[0];
          if (next !== "planner" && next !== "worker") return;
          setKind(next);
          setDraft(null);
          setPreview(null);
        }}
      >
        <Toggle value="planner">
          <T context="assessment agent that plans the work">Planner</T>
        </Toggle>
        <Toggle value="worker">
          <T context="assessment agent that does one task">Worker</T>
        </Toggle>
      </ToggleGroup>
      {query.error ? (
        <p role="alert" className="text-sm text-destructive">
          {query.error}
        </p>
      ) : null}
      <Textarea
        aria-label={gt`Custom instructions`}
        value={text}
        maxLength={32_000}
        disabled={pending || !canEdit || query.data === null}
        placeholder={gt`For example: start with the billing API.`}
        onChange={(event) => {
          setDraft(event.target.value);
          setPreview(null);
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={pending || !canEdit || draft === null || draft === (latest?.overrideText ?? "")}
          onClick={async () => {
            setPending(true);
            const saved = await save({
              environmentId,
              input: { assessmentId: assessment.id, kind, overrideText: text.trim() },
            });
            setPending(false);
            if (saved === null) return;
            setDraft(null);
            query.refresh();
          }}
        >
          <T>Save instructions</T>
        </Button>
        <Button
          variant="outline"
          disabled={pending || query.data === null}
          onClick={async () => {
            if (preview !== null) return setPreview(null);
            setPending(true);
            const result = await runPreview({
              environmentId,
              input: {
                assessmentId: assessment.id,
                kind,
                ...(draft === null ? {} : { overrideText: draft }),
              },
            });
            setPending(false);
            if (result !== null) setPreview(result.value.prompt);
          }}
        >
          {preview === null ? gt`Preview the full prompt` : gt`Hide preview`}
        </Button>
        {versions.length > 1 ? (
          <Select
            value={null}
            onValueChange={(value) => {
              const picked = versions.find((entry) => String(entry.version) === value);
              if (picked === undefined) return;
              setDraft(picked.overrideText);
              setPreview(null);
            }}
          >
            <SelectTrigger aria-label={gt`Earlier versions`} className="w-56">
              <SelectValue>{gt`Load an earlier version`}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {versions.slice(1).map((entry) => (
                <SelectItem key={entry.version} value={String(entry.version)}>
                  {gt`Version ${{ version: entry.version }} · ${{ date: formatDateTimeTimestamp(entry.createdAt, timestampFormat) }}`}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : null}
      </div>
      {preview === null ? null : (
        <pre className="max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap">
          {preview}
        </pre>
      )}
    </>
  );
}

function FallbacksForm({ project, assessment, onChanged }: PanelProps) {
  const gt = useGT();
  const { environmentId } = project;
  const { models } = useModelSelection(project);
  const [pending, setPending] = useState(false);
  const update = useReportedCommand(
    assessmentOperationsEnvironment.updateFallbacks,
    gt`Could not save the fallback models`,
  );
  const canEdit = useAtomValue(
    assessmentOperationsEnvironment.updateFallbacks.permissionAtom(environmentId),
  );
  const save = async (patch: {
    readonly planner?: ReadonlyArray<ModelSelection>;
    readonly worker?: ReadonlyArray<ModelSelection>;
  }) => {
    setPending(true);
    const saved = await update({
      environmentId,
      input: { assessmentId: assessment.id, ...patch },
    });
    setPending(false);
    if (saved !== null) onChanged();
  };
  return (
    <>
      <p className="text-sm text-muted-foreground">
        <T>Tried in order when the main model cannot start or its run fails.</T>
      </p>
      <div className="grid gap-4 md:grid-cols-2">
        <FallbackChain
          label={gt`Planner fallbacks`}
          chain={assessment.plannerFallbackModels ?? []}
          models={models}
          disabled={pending || !canEdit}
          onChange={(planner) => void save({ planner })}
        />
        <FallbackChain
          label={gt`Worker fallbacks`}
          chain={assessment.workerFallbackModels ?? []}
          models={models}
          disabled={pending || !canEdit}
          onChange={(worker) => void save({ worker })}
        />
      </div>
    </>
  );
}

function FallbackChain({
  label,
  chain,
  models,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly chain: ReadonlyArray<ModelSelection>;
  readonly models: ReadonlyArray<ModelOption>;
  readonly disabled: boolean;
  readonly onChange: (chain: ReadonlyArray<ModelSelection>) => void;
}) {
  const gt = useGT();
  const used = new Set(chain.map(modelOptionKey));
  const addable = models.filter((model) => !used.has(model.value));
  const nameOf = (selection: ModelSelection) =>
    models.find((model) => model.value === modelOptionKey(selection))?.label ?? selection.model;
  return (
    <div className="min-w-0 space-y-2">
      <p className="text-sm">{label}</p>
      {chain.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>None. A failed run retries on the same model.</T>
        </p>
      ) : (
        <ol className="divide-y rounded-md border">
          {chain.map((selection, index) => (
            <li
              key={modelOptionKey(selection)}
              className="flex items-center justify-between gap-2 px-3 py-1.5 text-sm"
            >
              <span className="min-w-0 truncate">
                {index + 1}. {nameOf(selection)}
              </span>
              <span className="flex shrink-0">
                <Button
                  size="icon-xs"
                  variant="ghost"
                  disabled={disabled || index === 0}
                  aria-label={gt`Move ${{ model: nameOf(selection) }} up`}
                  onClick={() =>
                    onChange([
                      ...chain.slice(0, index - 1),
                      selection,
                      chain[index - 1]!,
                      ...chain.slice(index + 1),
                    ])
                  }
                >
                  <ChevronUpIcon />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  disabled={disabled}
                  aria-label={gt`Remove ${{ model: nameOf(selection) }}`}
                  onClick={() => onChange(chain.filter((_, position) => position !== index))}
                >
                  <XIcon />
                </Button>
              </span>
            </li>
          ))}
        </ol>
      )}
      {chain.length >= MAX_FALLBACKS || addable.length === 0 ? null : (
        <Select
          value={null}
          disabled={disabled}
          onValueChange={(value) => {
            const picked = addable.find((model) => model.value === value);
            if (picked !== undefined) onChange([...chain, picked.selection]);
          }}
        >
          <SelectTrigger aria-label={gt`Add to ${{ list: label }}`}>
            <SelectValue>{gt`Add a model`}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {addable.map((model) => (
              <SelectItem key={model.value} value={model.value}>
                {model.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      )}
    </div>
  );
}

function Digests({ project, assessment }: Omit<PanelProps, "onChanged">) {
  const gt = useGT();
  const { environmentId } = project;
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const query = useEnvironmentQuery(
    assessmentOperationsEnvironment.digests({
      environmentId,
      input: { assessmentId: assessment.id },
    }),
  );
  const [pending, setPending] = useState(false);
  const [empty, setEmpty] = useState(false);
  const refresh = useReportedCommand(
    assessmentOperationsEnvironment.refreshDigest,
    gt`Could not refresh the history`,
  );
  const canRefresh = useAtomValue(
    assessmentOperationsEnvironment.refreshDigest.permissionAtom(environmentId),
  );
  return (
    <>
      <p className="text-sm text-muted-foreground">
        <T>
          A short summary of older work and facts. The planner reads it in place of the full list.
        </T>
      </p>
      {query.error ? (
        <p role="alert" className="text-sm text-destructive">
          {query.error}
        </p>
      ) : null}
      {query.data?.digests.map((digest) => (
        <div key={digest.id} className="space-y-1 rounded-md border p-3">
          <p className="text-xs text-muted-foreground">
            {gt`${{ intents: digest.intentCount }} tasks · ${{ facts: digest.factCount }} facts · updated ${{ date: formatDateTimeTimestamp(digest.updatedAt, timestampFormat) }}`}
          </p>
          <p className="text-sm whitespace-pre-wrap">{digest.summary}</p>
        </div>
      ))}
      {query.data?.digests.length === 0 ? (
        <p className="text-sm text-muted-foreground" role="status">
          {empty
            ? gt`Nothing is old enough to summarize. The planner still sees everything.`
            : gt`No summary yet.`}
        </p>
      ) : null}
      <Button
        variant="outline"
        disabled={pending || !canRefresh}
        onClick={async () => {
          setPending(true);
          const result = await refresh({ environmentId, input: { assessmentId: assessment.id } });
          setPending(false);
          if (result === null) return;
          setEmpty(result.value.digest === null);
          query.refresh();
        }}
      >
        <T>Refresh summary</T>
      </Button>
    </>
  );
}

function InheritForm({
  project,
  assessment,
  onChanged,
  onInherited,
}: PanelProps & { readonly onInherited: (id: AssessmentId) => void }) {
  const gt = useGT();
  const { environmentId } = project;
  const suggested = gt`${{ title: assessment.title }} follow-up`;
  const [title, setTitle] = useState("");
  const [pending, setPending] = useState(false);
  const inherit = useReportedCommand(
    assessmentOperationsEnvironment.inherit,
    gt`Could not create the follow-up`,
  );
  const canCreate = useAtomValue(
    assessmentOperationsEnvironment.inherit.permissionAtom(environmentId),
  );
  return (
    <>
      <p className="text-sm text-muted-foreground">
        <T>
          Creates a new assessment with this one's goals, targets, constraints, hints, tags and
          models. Findings and facts stay here.
        </T>
      </p>
      <div className="flex flex-wrap gap-2">
        <div className="min-w-48 flex-1">
          <Input
            aria-label={gt`Follow-up title`}
            value={title}
            maxLength={300}
            placeholder={suggested}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>
        <Button
          disabled={pending || !canCreate}
          onClick={async () => {
            setPending(true);
            const created = await inherit({
              environmentId,
              input: {
                sourceAssessmentId: assessment.id,
                title: title.trim() || suggested.slice(0, 300),
                description: "",
              },
            });
            setPending(false);
            if (created === null) return;
            onChanged();
            onInherited(created.value.id);
          }}
        >
          <T>Create follow-up</T>
        </Button>
      </div>
    </>
  );
}

/** Archive, export and scope sync, shown beside the assessment's title. */
export function AssessmentActions({
  project,
  assessment,
  onChanged,
  onTargetsChanged,
}: PanelProps & { readonly onTargetsChanged: () => void }) {
  const gt = useGT();
  const { environmentId } = project;
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const archived = assessment.archivedAt != null;
  const working = ["queued", "running", "settling"].includes(assessment.status);
  const archive = useReportedCommand(
    assessmentOperationsEnvironment.archive,
    archived ? gt`Could not unarchive the assessment` : gt`Could not archive the assessment`,
  );
  const exportAssessment = useReportedCommand(
    assessmentOperationsEnvironment.exportAssessment,
    gt`Could not export the assessment`,
  );
  const syncScope = useReportedCommand(
    assessmentOperationsEnvironment.scopeSync,
    gt`Could not add the engagement scope`,
  );
  const canEdit = useAtomValue(
    assessmentOperationsEnvironment.archive.permissionAtom(environmentId),
  );
  const input = { assessmentId: assessment.id };
  const act = async (action: "archive" | "export" | "sync") => {
    setPending(true);
    setNote(null);
    if (action === "archive") {
      const done = await archive({ environmentId, input: { ...input, archived: !archived } });
      if (done !== null) onChanged();
    } else if (action === "export") {
      const done = await exportAssessment({ environmentId, input });
      if (done !== null) {
        downloadText(done.value.filename, done.value.content, "application/json");
        if (done.value.truncated === true) {
          setNote(gt`The export left out part of this assessment because it is too large.`);
        }
      }
    } else {
      const done = await syncScope({ environmentId, input });
      if (done !== null) {
        setNote(
          !done.value.configured
            ? gt`This project has no engagement scope.`
            : done.value.added.length === 0
              ? gt`Every scope entry is already a target.`
              : gt`Added ${{ targets: done.value.added.map((target) => target.value).join(", ") }}`,
        );
        onTargetsChanged();
      }
    }
    setPending(false);
  };
  return (
    <>
      <Button
        variant="outline"
        size="compact"
        disabled={pending || !canEdit}
        onClick={() => void act("sync")}
      >
        <T>Add targets from scope</T>
      </Button>
      <Button
        variant="outline"
        size="compact"
        disabled={pending}
        onClick={() => void act("export")}
      >
        <T context="verb, download the assessment as a file">Export</T>
      </Button>
      <Button
        variant="outline"
        size="compact"
        // The server refuses too; a running assessment would keep working out of sight.
        disabled={pending || !canEdit || (working && !archived)}
        onClick={() => void act("archive")}
      >
        {archived ? gt`Unarchive` : gt({ context: "verb, archive the assessment" })`Archive`}
      </Button>
      {note === null ? null : (
        <p role="status" className="w-full text-right text-xs text-muted-foreground">
          {note}
        </p>
      )}
    </>
  );
}
