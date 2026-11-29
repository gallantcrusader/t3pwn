import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { randomUUID } from "../../lib/utils";
import { useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { CommandId, type EnvironmentId, type SecurityWorkflowInputs } from "@t3tools/contracts";
import { securityWorkflowTag } from "@t3tools/shared/securityWorkflows";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { useEnvironmentProviders, useEnvironments } from "../../state/environments";
import { useEnvironmentSettings } from "../../hooks/useSettings";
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
import { formatRelativeTimeLabel } from "../../timestampFormat";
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
  close,
}: {
  readonly project: EnvironmentProject;
  readonly initialTemplateId: string | null;
  readonly close: () => void;
}) {
  const gt = useGT();
  const environmentId = project.environmentId;
  const query = useEnvironmentQuery(
    securityWorkflowsEnvironment.templates({ environmentId, input: {} }),
  );
  const templates = query.data ?? [];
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
  });
  const [pending, setPending] = useState(false);
  const [scheduled, setScheduled] = useState(false);
  const start = useAtomCommand(securityWorkflowsEnvironment.start);
  const schedule = useAtomCommand(serverEnvironment.upsertScheduledTask);
  const canStart = useAtomValue(securityWorkflowsEnvironment.start.permissionAtom(environmentId));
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
      runtimeMode: settings.defaultRuntimeMode,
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
      const result = await start({ environmentId, input });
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
        label={gt("Template", { $context: "label for the workflow template picker" })}
        value={template?.id ?? ""}
        options={templates.map((entry) => ({ value: entry.id, label: entry.name }))}
        onChange={(value) => {
          setTemplateId(value);
          setScheduled(false);
        }}
      />
      <p className="text-sm text-muted-foreground">
        {template?.description ?? gt("Loading templates…")}
      </p>
      <Picker
        label={gt("Provider and model")}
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
        <Button
          variant="outline"
          disabled={!ready || !canSchedule || pending}
          onClick={() => void submit(true)}
        >
          <T>Schedule weekly</T>
        </Button>
      </div>
      {scheduled ? (
        <p role="status" className="text-sm">
          <T>Scheduled every seven days. Manage or pause it in Settings → Scheduled tasks.</T>
        </p>
      ) : null}
      <div className="space-y-2">
        <h3 className="text-sm font-medium">
          {template
            ? gt("{name} runs in this project", { name: template.name })
            : gt("Runs in this project")}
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
              {run.title} · {formatRelativeTimeLabel(run.createdAt)}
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
  const projects = useProjects().filter(
    (project) => project.archivedAt == null && !project.isScratch,
  );
  const { environments } = useEnvironments();
  const environmentLabel = (environmentId: EnvironmentId) =>
    environments.find((entry) => entry.environmentId === environmentId)?.label ?? environmentId;
  const [projectKey, setProjectKey] = useState<string | null>(null);
  const keyFor = (project: { readonly environmentId: EnvironmentId; readonly id: string }) =>
    `${project.environmentId}/${project.id}`;
  const requested = state.projectRef
    ? projects.find(
        (project) =>
          project.environmentId === state.projectRef?.environmentId &&
          project.id === state.projectRef.projectId,
      )
    : undefined;
  const project =
    projects.find((entry) => keyFor(entry) === projectKey) ?? requested ?? projects[0];
  const close = () => {
    useSecurityWorkflowDialog.setState({ open: false });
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
          <Picker
            label={gt("Project")}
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
          {state.open && project ? (
            <div className="mt-4">
              <WorkflowForm
                key={keyFor(project)}
                project={project}
                initialTemplateId={state.templateId}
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
