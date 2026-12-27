import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { randomUUID } from "../../lib/utils";
import { useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, Var, useGT, useMessages } from "gt-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type Finding } from "@t3tools/contracts/finding";
import { type SecurityWorkflowInputs } from "@t3tools/contracts/securityWorkflow";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { renderFindingInput, securityWorkflowTag } from "@t3tools/shared/securityWorkflows";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { useEnvironmentProviders, useEnvironments } from "../../state/environments";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { findingsStartWorkflow } from "../../state/findings";
import { securityWorkflowsEnvironment } from "../../state/securityWorkflows";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironmentQuery } from "../../state/query";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { Select, SelectTrigger, SelectValue, SelectPopup, SelectItem } from "../ui/select";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
} from "../ui/dialog";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { useSecurityWorkflowDialog } from "./dialogStore";

function Picker({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly onChange: (value: string) => void;
}) {
  return (
    <div className="space-y-1">
      <span className="text-sm">{label}</span>
      <Select
        value={value}
        onValueChange={(next) => {
          if (next !== null) onChange(next);
        }}
        items={options}
      >
        <SelectTrigger aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectPopup>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

function WorkflowForm({
  project,
  initialTemplateId,
  finding,
  close,
}: {
  readonly project: EnvironmentProject;
  readonly initialTemplateId: string | null;
  readonly finding: Finding | null;
  readonly close: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const environmentId = project.environmentId;
  const query = useEnvironmentQuery(
    securityWorkflowsEnvironment.templates({ environmentId, input: {} }),
  );
  // A run for a finding uses a template that takes one.
  const templates = (query.data ?? []).filter(
    (entry) => finding === null || entry.inputs.some((field) => field.name === "finding"),
  );
  const providersByEnvironment = useEnvironmentProviders();
  const providers = providersByEnvironment.get(environmentId) ?? [];
  const settings = useEnvironmentSettings(environmentId);
  const models = providers
    .filter((provider) => provider.availability !== "unavailable")
    .flatMap((provider) =>
      provider.models.map((model) => ({
        value: `${provider.instanceId}/${model.slug}`,
        label: `${provider.displayName ?? provider.driver} · ${model.name}`,
        selection: { instanceId: provider.instanceId, model: model.slug },
      })),
    );
  const defaultSelection = project.defaultModelSelection ?? settings.defaultModelSelection;
  const [modelKey, setModelKey] = useState(
    defaultSelection ? `${defaultSelection.instanceId}/${defaultSelection.model}` : "",
  );
  const chosenModel = models.find((model) => model.value === modelKey) ?? models[0];
  const [templateId, setTemplateId] = useState(initialTemplateId);
  const template = templates.find((entry) => entry.id === templateId) ?? templates[0];
  const [inputs, setInputs] = useState<SecurityWorkflowInputs>({
    target: project.workspaceRoot,
    scope: "",
    // A copy of the finding as it is now; the run keeps it if the finding changes later.
    ...(finding === null ? {} : { finding: renderFindingInput(finding) }),
  });
  const [pending, setPending] = useState(false);
  const [scheduled, setScheduled] = useState(false);
  const start = useAtomCommand(securityWorkflowsEnvironment.start);
  const startForFinding = useAtomCommand(findingsStartWorkflow);
  const schedule = useAtomCommand(serverEnvironment.upsertScheduledTask);
  const canStart = useAtomValue(
    (finding === null ? securityWorkflowsEnvironment.start : findingsStartWorkflow).permissionAtom(
      environmentId,
    ),
  );
  const canSchedule = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const navigate = useNavigate();
  const threads = useVisibleThreadShells();
  const runs = template
    ? threads
        .filter(
          (thread) =>
            thread.environmentId === environmentId &&
            thread.projectId === project.id &&
            thread.source.tags?.includes(securityWorkflowTag(template.id)) === true,
        )
        .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
    : [];
  const ready =
    template &&
    chosenModel &&
    template.inputs.every((field) => !field.required || inputs[field.name]?.trim());
  const submit = async (weekly: boolean) => {
    if (!ready || pending || !template || !chosenModel) return;
    setPending(true);
    const selection = { templateId: template.id, revision: template.revision, inputs };
    const input = {
      ...selection,
      commandId: CommandId.make(randomUUID()),
      projectId: project.id,
      modelSelection: chosenModel.selection,
      // The project's permission mode, as a new thread in it gets.
      runtimeMode: resolveProjectSettings(settings, project.id, project).settings
        .defaultRuntimeMode,
      interactionMode: "default" as const,
      workspaceStrategy: { type: "root" as const },
    };
    if (weekly) {
      const result = await schedule({
        environmentId,
        input: {
          ...input,
          title: template.name,
          // The server replaces this with the filled template.
          prompt: template.description,
          securityWorkflow: selection,
          enabled: true,
          threadMode: "new_thread",
          schedule: { type: "interval", everyMs: 604_800_000 },
        },
      });
      setPending(false);
      if (AsyncResult.isSuccess(result)) setScheduled(true);
    } else {
      const result =
        finding === null
          ? await start({ environmentId, input })
          : await startForFinding({ environmentId, input: { ...input, id: finding.id } });
      setPending(false);
      if (AsyncResult.isSuccess(result)) {
        close();
        await navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: result.value.threadId },
        });
      }
    }
  };
  if (query.error) return <p role="alert">{query.error}</p>;
  return (
    <div className="space-y-4">
      <Picker
        label={gt({ context: "label for the workflow template picker" })`Template`}
        value={template?.id ?? ""}
        options={templates.map((entry) => ({ value: entry.id, label: entry.name }))}
        onChange={(value) => {
          setTemplateId(value);
          setScheduled(false);
        }}
      />
      <p className="text-sm text-muted-foreground">
        {template?.description ?? gt`Loading templates…`}
      </p>
      {finding === null ? null : (
        <p className="text-sm text-muted-foreground">
          <T>
            This run is linked to the finding “<Var>{finding.title}</Var>” and appears on it.
          </T>
        </p>
      )}
      <Picker
        label={gt`Provider and model`}
        value={chosenModel?.value ?? ""}
        options={models}
        onChange={setModelKey}
      />
      <p className="text-sm text-muted-foreground">
        <T>
          Runs in the project folder with your default permissions. The agent may change source
          files for a fix candidate.
        </T>
      </p>
      {template?.inputs.map((field) => (
        <label className="block space-y-1" key={field.name}>
          <span className="text-sm">
            {field.label}
            {field.required ? " *" : ""}
          </span>
          <Textarea
            value={inputs[field.name] ?? ""}
            required={field.required}
            maxLength={32_000}
            onChange={(event) => {
              setInputs({ ...inputs, [field.name]: event.target.value });
              setScheduled(false);
            }}
          />
        </label>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button disabled={!ready || !canStart || pending} onClick={() => void submit(false)}>
          <T>Start workflow</T>
        </Button>
        {/* A schedule holds no finding link, so it is offered only without one. */}
        {finding === null ? (
          <Button
            variant="outline"
            disabled={!ready || !canSchedule || pending}
            onClick={() => void submit(true)}
          >
            <T>Schedule weekly</T>
          </Button>
        ) : null}
      </div>
      {scheduled ? (
        <p role="status" className="text-sm">
          <T>Scheduled every seven days. Manage or pause it in Settings → Scheduled tasks.</T>
        </p>
      ) : null}
      <div className="space-y-2">
        <h3 className="text-sm font-medium">
          {template
            ? gt`${{ name: template.name }} runs in this project`
            : gt`Runs in this project`}
        </h3>
        {runs.map((run) => (
          <div key={run.id}>
            <Button
              variant="ghost"
              onClick={() => {
                close();
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: { environmentId, threadId: run.id },
                });
              }}
            >
              {run.title} · {formatRelativeTimeLabel(run.createdAt, m)}
            </Button>
          </div>
        ))}
        {runs.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>No runs of this template yet.</T>
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function SecurityWorkflowDialog() {
  const gt = useGT();
  const state = useSecurityWorkflowDialog();
  const allProjects = useProjects();
  const projects = allProjects.filter(
    (project) => project.archivedAt == null && !project.isScratch,
  );
  const { environments } = useEnvironments();
  const environmentLabel = (environmentId: EnvironmentId) =>
    environments.find((entry) => entry.environmentId === environmentId)?.label ?? environmentId;
  const [projectKey, setProjectKey] = useState<string | null>(null);
  const keyFor = (project: { readonly environmentId: EnvironmentId; readonly id: string }) =>
    `${project.environmentId}/${project.id}`;
  // A finding's project is used as it is, archived or not.
  const requested = state.projectRef
    ? (state.finding === null ? projects : allProjects).find(
        (project) =>
          project.environmentId === state.projectRef?.environmentId &&
          project.id === state.projectRef.projectId,
      )
    : undefined;
  // A finding belongs to one project, so its run cannot move to another.
  const project =
    state.finding === null
      ? (projects.find((entry) => keyFor(entry) === projectKey) ?? requested ?? projects[0])
      : requested;
  const close = () => {
    useSecurityWorkflowDialog.setState({ open: false, finding: null });
    setProjectKey(null);
  };
  return (
    <Dialog
      open={state.open}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Security workflows</T>
          </DialogTitle>
          <DialogDescription>
            <T>Start a thread from a security template, or review its runs.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {state.finding === null ? (
            <Picker
              label={gt`Project`}
              value={project ? keyFor(project) : ""}
              options={projects.map((entry) => ({
                value: keyFor(entry),
                label:
                  environments.length > 1
                    ? `${entry.title} · ${environmentLabel(entry.environmentId)}`
                    : entry.title,
              }))}
              onChange={setProjectKey}
            />
          ) : null}
          {state.open && project ? (
            <div className="mt-4">
              <WorkflowForm
                key={`${keyFor(project)}/${state.finding?.id ?? ""}`}
                project={project}
                initialTemplateId={state.templateId}
                finding={state.finding}
                close={close}
              />
            </div>
          ) : (
            <p>
              <T>Choose a project to start.</T>
            </p>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
