import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  SWARM_START_DRAFT,
  swarmFailureMessage,
  swarmStartInput,
  swarmStartModels,
  swarmStartReady,
  withSwarmAgentCount,
} from "@t3tools/client-runtime/state/swarms";
import {
  clampManagedRuntimeMode,
  managedRuntimeModeDenial,
} from "@t3tools/contracts/managedPolicy";
import { CommandId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  SWARM_DEFAULT_HANDLES,
  SWARM_GOAL_MAX_LENGTH,
  SWARM_MAX_MEMBERS,
} from "@t3tools/contracts/swarm";
import { createModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useProjects } from "../../state/entities";
import { useEnvironmentProviders, useEnvironments } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { swarmsStart } from "../../state/swarms";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { runtimeModeConfig, runtimeModeOptions } from "../chat/runtimeModeConfig";
import { useManagedPolicy } from "~/state/managedPolicy";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { useSwarmStartDialog } from "./dialogStore";
import { SwarmAvatar } from "./SwarmAvatar";

const MEMBER_COUNTS = Array.from({ length: SWARM_MAX_MEMBERS }, (_, index) => index + 1);

function Field({
  label,
  children,
}: {
  readonly label: string;
  readonly children: React.ReactNode;
}) {
  return (
    <div className="space-y-1">
      <span className="text-sm">{label}</span>
      {children}
    </div>
  );
}

function StartForm({
  project,
  close,
}: {
  readonly project: EnvironmentProject;
  readonly close: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const environmentId = project.environmentId;
  const providers = useEnvironmentProviders().get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const settings = useEnvironmentSettings(environmentId);
  const entries = providerInstanceEntriesFor(providers, settings, project.id);
  const managedPolicy = useManagedPolicy(environmentId);
  const fallback = scheduledTaskDefaultModel({ settings, providers, managedPolicy }, project);
  const [draft, setDraft] = useState(SWARM_START_DRAFT);
  const [pending, setPending] = useState(false);
  const start = useAtomCommand(swarmsStart);
  const canStart = useAtomValue(swarmsStart.permissionAtom(environmentId));
  const selections = swarmStartModels(draft, fallback);
  const requestedMode = draft.runtimeMode ?? settings.defaultRuntimeMode;
  const mode = clampManagedRuntimeMode(managedPolicy, requestedMode) ?? requestedMode;
  const ready = swarmStartReady(draft, fallback);

  const submit = async () => {
    if (pending) return;
    const input = swarmStartInput(draft, {
      commandId: CommandId.make(randomUUID()),
      projectId: project.id,
      runtimeMode: mode,
      fallback,
    });
    if (input === null) return;
    setPending(true);
    const result = await start({ environmentId, input });
    setPending(false);
    if (AsyncResult.isSuccess(result)) {
      close();
      await navigate({
        to: "/swarms",
        search: { env: environmentId, project: project.id, swarm: result.value.id },
      });
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Could not start the swarm`,
        description: swarmFailureMessage(squashAtomCommandFailure(result), m),
      });
    }
  };

  return (
    <div className="space-y-4">
      <Field label={gt({ context: "what a swarm of agents should achieve" })`Goal`}>
        <Textarea
          value={draft.goal}
          maxLength={SWARM_GOAL_MAX_LENGTH}
          placeholder={gt`What should the agents achieve together?`}
          onChange={(event) => setDraft({ ...draft, goal: event.target.value })}
        />
      </Field>
      <Field label={gt`Agents`}>
        <Select
          value={String(draft.models.length)}
          onValueChange={(next) => {
            if (next !== null) setDraft(withSwarmAgentCount(draft, Number(next)));
          }}
        >
          <SelectTrigger aria-label={gt`Number of agents`}>
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {MEMBER_COUNTS.map((count) => (
              <SelectItem key={count} value={String(count)}>
                {count}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </Field>
      <div className="space-y-2">
        {selections.map((selection, index) => {
          const handle = SWARM_DEFAULT_HANDLES[index] ?? "";
          return (
            <div key={handle} className="flex items-center gap-2">
              <SwarmAvatar handle={handle} ordinal={index} />
              <span className="w-10 font-mono text-sm">{handle}</span>
              {selection === null ? (
                <span className="text-sm text-muted-foreground">
                  <T>No model is available. Set up a provider in Settings.</T>
                </span>
              ) : (
                <ProviderModelPicker
                  environmentId={environmentId}
                  workspaceCwd={project.workspaceRoot}
                  activeInstanceId={selection.instanceId}
                  model={selection.model}
                  lockedProvider={null}
                  instanceEntries={entries}
                  modelOptionsByInstance={getCustomModelOptionsByInstance(
                    settings,
                    providers,
                    selection.instanceId,
                    selection.model,
                  )}
                  isComposerOwned={false}
                  disabled={pending}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  triggerAriaLabel={gt`Model for ${{ handle: handle }}`}
                  onInstanceModelChange={(instanceId, model) =>
                    setDraft({
                      ...draft,
                      models: draft.models.map((current, at) =>
                        at === index ? createModelSelection(instanceId, model) : current,
                      ),
                    })
                  }
                />
              )}
            </div>
          );
        })}
      </div>
      <Field label={gt`Permissions`}>
        <Select
          value={mode}
          onValueChange={(next) => {
            if (next !== null) setDraft({ ...draft, runtimeMode: next });
          }}
        >
          <SelectTrigger aria-label={gt`Permissions`}>
            <SelectValue>{m(runtimeModeConfig[mode].label)}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {runtimeModeOptions
              .filter(
                (option) =>
                  option === mode || managedRuntimeModeDenial(managedPolicy, option) === undefined,
              )
              .map((option) => (
                <SelectItem key={option} value={option}>
                  {m(runtimeModeConfig[option].label)}
                </SelectItem>
              ))}
          </SelectPopup>
        </Select>
      </Field>
      <Field label={gt`Workspace`}>
        <Select
          value={draft.workspace}
          onValueChange={(next) => {
            if (next !== null) setDraft({ ...draft, workspace: next });
          }}
        >
          <SelectTrigger aria-label={gt`Workspace`}>
            <SelectValue>
              {draft.workspace === "worktree"
                ? gt`A new worktree for each agent`
                : gt`The project folder, shared`}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="worktree">{gt`A new worktree for each agent`}</SelectItem>
            <SelectItem value="root">{gt`The project folder, shared`}</SelectItem>
          </SelectPopup>
        </Select>
      </Field>
      <p className="text-sm text-muted-foreground">
        <T>
          Each agent runs as its own thread and uses its model like any other thread. They talk to
          each other in the swarm’s forum, where you can read along and post.
        </T>
      </p>
      <Button disabled={!ready || !canStart || pending} onClick={() => void submit()}>
        <T>Start swarm</T>
      </Button>
    </div>
  );
}

export function SwarmStartDialog() {
  const gt = useGT();
  const state = useSwarmStartDialog();
  const projects = useProjects().filter((project) => project.archivedAt == null);
  const { environments } = useEnvironments();
  const [projectKey, setProjectKey] = useState<string | null>(null);
  const keyFor = (project: { readonly environmentId: EnvironmentId; readonly id: string }) =>
    `${project.environmentId}/${project.id}`;
  const labelFor = (project: EnvironmentProject) =>
    environments.length > 1
      ? `${project.title} · ${environments.find((entry) => entry.environmentId === project.environmentId)?.label ?? project.environmentId}`
      : project.title;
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
    useSwarmStartDialog.setState({ open: false });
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
            <T>Start a swarm</T>
          </DialogTitle>
          <DialogDescription>
            <T>Several agents work on one goal and coordinate in a shared forum.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Field label={gt`Project`}>
            <Select value={project ? keyFor(project) : null} onValueChange={setProjectKey}>
              <SelectTrigger aria-label={gt`Project`}>
                <SelectValue>{project ? labelFor(project) : gt`Choose a project`}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {projects.map((entry) => (
                  <SelectItem key={keyFor(entry)} value={keyFor(entry)}>
                    {labelFor(entry)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </Field>
          {state.open && project ? (
            <div className="mt-4">
              <StartForm key={keyFor(project)} project={project} close={close} />
            </div>
          ) : (
            <p className="mt-4 text-muted-foreground">
              <T>Add a project to start a swarm in it.</T>
            </p>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
