import { useAtom, useAtomValue } from "@effect/atom-react";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  SWARM_START_DRAFT,
  swarmFailureMessage,
  swarmStartInput,
  swarmStartModels,
  swarmStartReady,
  withSwarmAgentCount,
} from "@t3tools/client-runtime/state/swarms";
import { clampManagedRuntimeMode } from "@t3tools/contracts/managedPolicy";
import { CommandId, EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import {
  SWARM_DEFAULT_HANDLES,
  SWARM_GOAL_MAX_LENGTH,
  SWARM_MAX_MEMBERS,
} from "@t3tools/contracts/swarm";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { NumberField } from "../../components/ui/NumberField";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import { uuidv4 } from "../../lib/uuid";
import { useEnvironmentServerConfig, useProjects } from "../../state/entities";
import { swarmsStart } from "../../state/swarms";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  RUNTIME_MODE_CHOICES,
  withManagedRuntimeModeLimits,
} from "../threads/thread-settings-options";
import { ThreadSettingsPickerScreen } from "../threads/ThreadSettingsSheet";
import { SwarmAvatar } from "./SwarmAvatar";

export type SwarmStartParams = {
  readonly environmentId: string;
  readonly projectId: string;
};

// An atom because the model picker is a route of its own, over the form.
const swarmStartDraftAtom = Atom.family((_projectKey: string) => Atom.make(SWARM_START_DRAFT));

function useSwarmStart(params: SwarmStartParams) {
  const environmentId = EnvironmentId.make(params.environmentId);
  const projectId = ProjectId.make(params.projectId);
  const project =
    useProjects().find(
      (entry) => entry.environmentId === environmentId && entry.id === projectId,
    ) ?? null;
  const config = useEnvironmentServerConfig(environmentId);
  const [draft, setDraft] = useAtom(swarmStartDraftAtom(`${environmentId}:${projectId}`));
  const requestedMode =
    draft.runtimeMode ??
    config?.settings.defaultRuntimeMode ??
    DEFAULT_SERVER_SETTINGS.defaultRuntimeMode;
  return {
    environmentId,
    projectId,
    project,
    config,
    draft,
    setDraft,
    fallback: scheduledTaskDefaultModel(config, project),
    runtimeMode: clampManagedRuntimeMode(config?.managedPolicy, requestedMode) ?? requestedMode,
  };
}

export function SwarmStartRouteScreen({ route }: StaticScreenProps<SwarmStartParams>) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { environmentId, projectId, project, config, draft, setDraft, fallback, runtimeMode } =
    useSwarmStart(route.params);
  const start = useAtomCommand(swarmsStart, { reportFailure: false });
  const canStart = useAtomValue(swarmsStart.permissionAtom(environmentId));
  const [pending, setPending] = useState(false);
  const selections = swarmStartModels(draft, fallback);
  const modelOptions = buildModelOptions(config, null, undefined, projectId);
  const runtimeModeChoices = withManagedRuntimeModeLimits(
    RUNTIME_MODE_CHOICES,
    [config?.managedPolicy],
    m,
  );
  const ready = swarmStartReady(draft, fallback);

  const submit = async () => {
    const input = swarmStartInput(draft, {
      commandId: CommandId.make(uuidv4()),
      projectId,
      runtimeMode,
      creationSource: "mobile",
      fallback,
    });
    if (input === null || pending) return;
    setPending(true);
    const result = await start({ environmentId, input });
    setPending(false);
    if (result._tag === "Success") {
      navigation.dispatch(
        StackActions.replace("Swarm", { environmentId, swarmId: result.value.id }),
      );
    } else if (!isAtomCommandInterrupted(result)) {
      Dialog.alert(
        gt`Could not start the swarm`,
        swarmFailureMessage(squashAtomCommandFailure(result), m),
      );
    }
  };

  return (
    <KeyboardAvoidingView automaticOffset behavior="height" className="flex-1 bg-screen">
      <AppBar
        title={gt`Start swarm`}
        onBack={() => {
          if (navigation.canGoBack()) navigation.goBack();
        }}
      />
      {project === null ? (
        <EmptyState
          variant="plain"
          title={gt`Project unavailable`}
          detail={gt`It was removed, or its environment is not connected.`}
        />
      ) : (
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="gap-6 px-5 pt-4"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        >
          <ListSection
            title={gt({ context: "what a swarm of agents should achieve" })`Goal`}
            footer={gt`Each agent runs as its own thread and uses its model like any other thread. They talk to each other in the swarm’s forum, where you can read along and post.`}
          >
            <TextInput
              accessibilityLabel={gt({ context: "what a swarm of agents should achieve" })`Goal`}
              multiline
              maxLength={SWARM_GOAL_MAX_LENGTH}
              textAlignVertical="top"
              placeholder={gt`What should the agents achieve together?`}
              placeholderTextColorClassName="accent-foreground-muted"
              value={draft.goal}
              onChangeText={(goal) => setDraft((current) => ({ ...current, goal }))}
              editable={!pending}
              className="max-h-48 min-h-24 px-4 py-3 text-base text-foreground"
            />
          </ListSection>

          <ListSection
            title={gt`Agents`}
            footer={
              fallback === null && draft.models.includes(null)
                ? gt`No model is available. Set up a provider in Settings.`
                : undefined
            }
          >
            <View className="min-h-14 flex-row items-center justify-between gap-3 px-4 py-1.5">
              <Text textRole="body" className="text-foreground">
                <T>Number of agents</T>
              </Text>
              <NumberField
                label={gt`Number of agents`}
                min={1}
                max={SWARM_MAX_MEMBERS}
                value={draft.models.length}
                disabled={pending}
                onValueChange={(count) =>
                  setDraft((current) => withSwarmAgentCount(current, count))
                }
              />
            </View>
            {selections.map((selection, index) => {
              const handle = SWARM_DEFAULT_HANDLES[index] ?? "";
              return (
                <View key={handle} className="border-t border-border-subtle">
                  <ListRow
                    leading={<SwarmAvatar handle={handle} ordinal={index} />}
                    label={handle}
                    detail={
                      selection === null
                        ? gt`Choose model`
                        : (modelOptions.find(
                            (option) =>
                              option.selection.instanceId === selection.instanceId &&
                              option.selection.model === selection.model,
                          )?.label ?? selection.model)
                    }
                    disabled={pending}
                    onPress={() =>
                      navigation.dispatch(
                        StackActions.push("SwarmStartModel", { ...route.params, index }),
                      )
                    }
                  />
                </View>
              );
            })}
          </ListSection>

          <ListSection title={gt`Permissions`}>
            {runtimeModeChoices.map((choice, index) => (
              <ListChoiceRow
                key={choice.mode}
                label={m(choice.label)}
                description={choice.disabledReason ?? m(choice.description)}
                selected={runtimeMode === choice.mode}
                separated={index > 0}
                disabled={pending || choice.disabledReason !== undefined}
                onPress={() => setDraft((current) => ({ ...current, runtimeMode: choice.mode }))}
              />
            ))}
          </ListSection>

          <ListSection title={gt`Workspace`}>
            <ListChoiceRow
              label={gt`A new worktree for each agent`}
              selected={draft.workspace === "worktree"}
              disabled={pending}
              onPress={() => setDraft((current) => ({ ...current, workspace: "worktree" }))}
            />
            <ListChoiceRow
              label={gt`The project folder, shared`}
              selected={draft.workspace === "root"}
              separated
              disabled={pending}
              onPress={() => setDraft((current) => ({ ...current, workspace: "root" }))}
            />
          </ListSection>

          <Button
            label={gt`Start swarm`}
            fullWidth
            disabled={!ready || !canStart || pending}
            loading={pending}
            onPress={() => void submit()}
          />
        </ScreenScrollView>
      )}
    </KeyboardAvoidingView>
  );
}

/** The model picker for one agent of the swarm being set up. */
export function SwarmStartModelRouteScreen({
  route,
}: StaticScreenProps<SwarmStartParams & { readonly index: number }>) {
  const navigation = useNavigation();
  const { environmentId, projectId, project, config, draft, setDraft, fallback, runtimeMode } =
    useSwarmStart(route.params);
  const { index } = route.params;
  const selected = draft.models[index] ?? fallback;
  const providerGroups = groupByProvider(buildModelOptions(config, selected, undefined, projectId));
  const select = (selection: ModelSelection) =>
    setDraft((current) => ({
      ...current,
      models: current.models.map((model, at) => (at === index ? selection : model)),
    }));
  return (
    <ThreadSettingsPickerScreen
      environmentId={environmentId}
      projectId={projectId}
      cwd={project?.workspaceRoot ?? null}
      providerGroups={providerGroups}
      selectedModel={selected}
      // The goal is shared by every agent, so one agent's model options never rewrite it.
      prompt=""
      onPromptChange={() => {}}
      onSelectModel={(option) => select(option.selection)}
      onUpdateOptionSelections={(options) => {
        if (selected !== null) select({ ...selected, options });
      }}
      runtimeMode={runtimeMode}
      onUpdateRuntimeMode={(mode) => setDraft((current) => ({ ...current, runtimeMode: mode }))}
      onClose={() => navigation.goBack()}
    />
  );
}
