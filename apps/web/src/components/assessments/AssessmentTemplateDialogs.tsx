import { useAtomValue } from "@effect/atom-react";
import { weeklyScheduleAt } from "@t3tools/client-runtime/scheduled-task-time-zone";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { type AssessmentCategory, type AssessmentId } from "@t3tools/contracts/assessment";
import { type AssessmentTemplate } from "@t3tools/contracts/assessmentOperations";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { randomUUID } from "../../lib/utils";
import { assessmentEngineStart } from "../../state/assessments";
import { assessmentOperationsEnvironment } from "../../state/assessmentOperations";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import {
  CATEGORIES,
  CATEGORY_LABELS,
  confirmDestructive,
  parseTags,
  PickerField,
  ScopeTargetsField,
  useModelSelection,
  useReportedCommand,
  useScopeTargets,
} from "./assessmentFields";

const WORKER_SLOTS = ["1", "2", "3", "4", "5", "6", "7", "8"].map((value) => ({
  value,
  label: value,
}));

function useTemplates(project: EnvironmentProject) {
  return useEnvironmentQuery(
    assessmentOperationsEnvironment.templates({
      environmentId: project.environmentId,
      input: { projectId: project.id },
    }),
  );
}

export function StartFromTemplateDialog({
  project,
  onClose,
  onCreated,
}: {
  readonly project: EnvironmentProject;
  readonly onClose: () => void;
  readonly onCreated: (id: AssessmentId) => void;
}) {
  const gt = useGT();
  const { environmentId } = project;
  const query = useTemplates(project);
  const templates = query.data?.templates ?? [];
  const [templateId, setTemplateId] = useState<string | null>(null);
  const template = templates.find((entry) => entry.id === templateId) ?? templates[0];
  const [title, setTitle] = useState("");
  // Null follows the template, so switching templates swaps the text until it is edited.
  const [goalDraft, setGoal] = useState<string | null>(null);
  const goal = goalDraft ?? template?.goalTemplate ?? "";
  const scopeTargets = useScopeTargets(environmentId, project.id);
  const [targetsDraft, setTargets] = useState<ReadonlyArray<string> | null>(null);
  const targets = targetsDraft ?? scopeTargets;
  const { models, setModelKey, chosen } = useModelSelection(project);
  const [pending, setPending] = useState(false);
  const scheduledTasks = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const create = useReportedCommand(
    assessmentOperationsEnvironment.createFromTemplate,
    gt`Could not create the assessment`,
  );
  const start = useReportedCommand(assessmentEngineStart, gt`Could not start the assessment`);
  const schedule = useReportedCommand(
    serverEnvironment.upsertScheduledTask,
    gt`Could not schedule the assessment`,
  );
  const canCreate = useAtomValue(
    assessmentOperationsEnvironment.createFromTemplate.permissionAtom(environmentId),
  );
  const canSchedule = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const offersSchedule =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
      .scheduledAssessments === true;

  const submit = async (action: "create" | "start" | "schedule") => {
    if (template === undefined || pending) return;
    const name = title.trim() || template.name;
    setPending(true);
    if (action === "schedule") {
      if (chosen === undefined) return setPending(false);
      const saved = await schedule({
        environmentId,
        input: {
          commandId: CommandId.make(randomUUID()),
          title: name,
          prompt: goal.trim(),
          assessment: { templateId: template.id, revision: template.revision, targets },
          enabled: true,
          schedule: weeklyScheduleAt(new Date(), scheduledTasks.data?.timeZone),
          projectId: project.id,
          threadMode: "new_thread",
          workspaceStrategy: { type: "root" },
          modelSelection: chosen.selection,
          runtimeMode: "full-access",
          interactionMode: "default",
          creationSource: "web",
        },
      });
      setPending(false);
      if (saved !== null) onClose();
      return;
    }
    const created = await create({
      environmentId,
      input: {
        templateId: template.id,
        projectId: project.id,
        title: name,
        description: "",
        goal: goal.trim(),
        targets,
        ...(chosen === undefined ? {} : { modelSelection: chosen.selection }),
      },
    });
    if (created !== null && action === "start" && chosen !== undefined) {
      await start({
        environmentId,
        input: { assessmentId: created.value.id, modelSelection: chosen.selection },
      });
    }
    setPending(false);
    if (created !== null) onCreated(created.value.id);
  };

  const ready = template !== undefined && goal.trim().length > 0 && !pending;
  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>New assessment from a template</T>
          </DialogTitle>
          <DialogDescription>
            <T>Run it once, or repeat it every week against the same targets.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            {query.error ? (
              <p role="alert" className="text-sm text-destructive">
                {query.error}
              </p>
            ) : null}
            <PickerField
              label={gt({ context: "label for the assessment template picker" })`Template`}
              value={template?.id ?? ""}
              options={templates.map((entry) => ({ value: entry.id, label: entry.name }))}
              onChange={setTemplateId}
            />
            <p className="text-sm text-muted-foreground">
              {template?.description ?? (query.error ? null : gt`Loading templates…`)}
            </p>
            <label className="block space-y-1">
              <span className="text-sm">
                <T>Title</T>
              </span>
              <Input
                value={title}
                maxLength={300}
                placeholder={template?.name}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-sm">
                <T>Goal</T>
              </span>
              <Textarea
                value={goal}
                maxLength={32_000}
                className="max-h-64 overflow-y-auto"
                onChange={(event) => setGoal(event.target.value)}
              />
            </label>
            <ScopeTargetsField scopeTargets={scopeTargets} value={targets} onChange={setTargets} />
            <PickerField
              label={gt`Planner and worker model`}
              value={chosen?.value ?? ""}
              options={models}
              onChange={setModelKey}
            />
          </div>
        </DialogPanel>
        <DialogFooter>
          {offersSchedule ? (
            <Button
              variant="outline"
              disabled={
                !ready ||
                !canSchedule ||
                chosen === undefined ||
                targets.length === 0 ||
                scheduledTasks.data === null
              }
              onClick={() => void submit("schedule")}
            >
              <T>Schedule weekly</T>
            </Button>
          ) : null}
          <Button
            variant="outline"
            disabled={!ready || !canCreate}
            onClick={() => void submit("create")}
          >
            <T>Create without running</T>
          </Button>
          <Button
            disabled={!ready || !canCreate || chosen === undefined}
            onClick={() => void submit("start")}
          >
            <T>Create and run</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

interface TemplateDraft {
  readonly id: AssessmentTemplate["id"] | null;
  readonly name: string;
  readonly description: string;
  readonly category: AssessmentCategory;
  readonly goalTemplate: string;
  readonly workerSlots: string;
  readonly tags: string;
}

const EMPTY_TEMPLATE: TemplateDraft = {
  id: null,
  name: "",
  description: "",
  category: "web",
  goalTemplate: "",
  workerSlots: "3",
  tags: "",
};

const toDraft = (template: AssessmentTemplate): TemplateDraft => ({
  id: template.id,
  name: template.name,
  description: template.description,
  category: template.category,
  goalTemplate: template.goalTemplate,
  workerSlots: String(template.defaultWorkerSlots),
  tags: template.defaultTags.join(", "),
});

export function ManageTemplatesDialog({
  project,
  onClose,
}: {
  readonly project: EnvironmentProject;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId } = project;
  const query = useTemplates(project);
  const [draft, setDraft] = useState<TemplateDraft | null>(null);
  const [pending, setPending] = useState(false);
  const create = useReportedCommand(
    assessmentOperationsEnvironment.templateCreate,
    gt`Could not save the template`,
  );
  const update = useReportedCommand(
    assessmentOperationsEnvironment.templateUpdate,
    gt`Could not save the template`,
  );
  const remove = useReportedCommand(
    assessmentOperationsEnvironment.templateDelete,
    gt`Could not delete the template`,
  );
  const canEdit = useAtomValue(
    assessmentOperationsEnvironment.templateUpdate.permissionAtom(environmentId),
  );
  const edit = (patch: Partial<TemplateDraft>) =>
    setDraft((current) => (current === null ? null : { ...current, ...patch }));

  const save = async () => {
    if (draft === null) return;
    const fields = {
      name: draft.name.trim(),
      description: draft.description.trim(),
      category: draft.category,
      goalTemplate: draft.goalTemplate.trim(),
      defaultWorkerSlots: Number(draft.workerSlots),
      defaultTags: parseTags(draft.tags),
    };
    setPending(true);
    const saved =
      draft.id === null
        ? await create({ environmentId, input: { projectId: project.id, ...fields } })
        : await update({ environmentId, input: { id: draft.id, ...fields } });
    setPending(false);
    if (saved === null) return;
    setDraft(null);
    query.refresh();
  };
  const removeTemplate = async (template: AssessmentTemplate) => {
    const confirmed = await confirmDestructive(
      gt`Delete "${{ title: template.name }}"?`,
      gt`Recurring assessments that use it stop running. Assessments already created from it stay.`,
    );
    if (!confirmed) return;
    setPending(true);
    const removed = await remove({ environmentId, input: { id: template.id } });
    setPending(false);
    if (removed !== null) query.refresh();
  };

  return (
    <Dialog
      open
      disablePointerDismissal={draft !== null}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {draft === null
              ? gt`Assessment templates`
              : draft.id === null
                ? gt`New template`
                : gt`Edit template`}
          </DialogTitle>
          <DialogDescription>
            <T>Templates you add belong to this project. Built-in ones can be copied.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {draft === null ? (
            <>
              {query.error ? (
                <p role="alert" className="text-sm text-destructive">
                  {query.error}
                </p>
              ) : query.data === null ? (
                <p className="text-sm text-muted-foreground" role="status">
                  <T>Loading templates…</T>
                </p>
              ) : null}
              <ul className="divide-y">
                {query.data?.templates.map((template) => (
                  <li key={template.id} className="flex items-start justify-between gap-3 py-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium">{template.name}</span>
                        <Badge variant="outline">
                          {messages(CATEGORY_LABELS[template.category])}
                        </Badge>
                        {template.builtin ? (
                          <Badge variant="secondary">
                            <T>Built in</T>
                          </Badge>
                        ) : null}
                      </div>
                      <p className="line-clamp-2 text-sm text-muted-foreground">
                        {template.description || template.goalTemplate}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      {template.builtin ? null : (
                        <>
                          <Button
                            size="compact"
                            variant="ghost"
                            disabled={pending || !canEdit}
                            aria-label={gt`Edit ${{ title: template.name }}`}
                            onClick={() => setDraft(toDraft(template))}
                          >
                            <T>Edit</T>
                          </Button>
                          <Button
                            size="compact"
                            variant="ghost-destructive"
                            disabled={pending || !canEdit}
                            aria-label={gt`Delete ${{ title: template.name }}`}
                            onClick={() => void removeTemplate(template)}
                          >
                            <T context="verb, delete the template">Delete</T>
                          </Button>
                        </>
                      )}
                      <Button
                        size="compact"
                        variant="ghost"
                        disabled={pending || !canEdit}
                        aria-label={gt`Copy ${{ title: template.name }}`}
                        onClick={() =>
                          setDraft({
                            ...toDraft(template),
                            id: null,
                            name: gt`${{ title: template.name }} copy`,
                          })
                        }
                      >
                        <T context="verb, duplicate the template">Copy</T>
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <fieldset disabled={pending} className="min-w-0 space-y-4">
              <label className="block space-y-1">
                <span className="text-sm">
                  <T>Name</T>
                </span>
                <Input
                  value={draft.name}
                  maxLength={200}
                  onChange={(event) => edit({ name: event.target.value })}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-sm">
                  <T>Description</T>
                </span>
                <Input
                  value={draft.description}
                  onChange={(event) => edit({ description: event.target.value })}
                />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <PickerField
                  label={gt`Category`}
                  value={draft.category}
                  options={CATEGORIES.map((value) => ({
                    value,
                    label: messages(CATEGORY_LABELS[value]),
                  }))}
                  onChange={(value) => edit({ category: value as AssessmentCategory })}
                />
                <PickerField
                  label={gt`Workers at once`}
                  value={draft.workerSlots}
                  options={WORKER_SLOTS}
                  onChange={(workerSlots) => edit({ workerSlots })}
                />
              </div>
              <label className="block space-y-1">
                <span className="text-sm">
                  <T>Goal</T>
                </span>
                <Textarea
                  value={draft.goalTemplate}
                  maxLength={32_000}
                  className="max-h-64 overflow-y-auto"
                  onChange={(event) => edit({ goalTemplate: event.target.value })}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-sm">
                  <T>Tags, separated by commas</T>
                </span>
                <Input
                  value={draft.tags}
                  onChange={(event) => edit({ tags: event.target.value })}
                />
              </label>
            </fieldset>
          )}
        </DialogPanel>
        <DialogFooter>
          {draft === null ? (
            <Button disabled={!canEdit} onClick={() => setDraft(EMPTY_TEMPLATE)}>
              <T>New template</T>
            </Button>
          ) : (
            <>
              <Button variant="outline" disabled={pending} onClick={() => setDraft(null)}>
                <T>Back</T>
              </Button>
              <Button
                disabled={
                  pending ||
                  !canEdit ||
                  draft.name.trim().length === 0 ||
                  draft.goalTemplate.trim().length === 0
                }
                onClick={() => void save()}
              >
                <T>Save template</T>
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
