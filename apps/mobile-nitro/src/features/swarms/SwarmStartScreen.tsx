import { useAtomValue } from "@effect/atom-react";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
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
import { CommandId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_RUNTIME_MODE } from "@t3tools/contracts/providerPolicy";
import {
  SWARM_DEFAULT_HANDLES,
  SWARM_GOAL_MAX_LENGTH,
  SWARM_MAX_MEMBERS,
} from "@t3tools/contracts/swarm";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { swarmsStart } from "../../state/swarms.ts";
import { projectAtomOrNone } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert } from "../../ui/uikit.ts";
import { openModelPickerForDraft, RUNTIME_MODE_CHOICES } from "../modelPicker/ModelPicker.tsx";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { buildModelOptions, findModelOption } from "../modelPicker/modelOptions.ts";
import { FieldRow, SettingsPage, ValueRow } from "../settings/controls.tsx";
import { SwarmAvatar } from "./SwarmParts.tsx";

const MEMBER_COUNTS = Array.from({ length: SWARM_MAX_MEMBERS }, (_, index) => index + 1);
const WORKSPACES = [
  { id: "worktree", label: msg("A new worktree for each agent") },
  { id: "root", label: msg("The project folder, shared") },
] as const;

/** Web's SwarmStartDialog as a page: a goal, the agents and their models, then the forum. */
export function SwarmStartScreen() {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environmentId, projectId } = useRoute().params as DetailRoutes["SwarmStart"];
  const project = useAtomValue(projectAtomOrNone(environmentId, projectId));
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canStart = useAtomValue(swarmsStart.permissionAtom(environmentId));
  const fallback = scheduledTaskDefaultModel(config, project);
  const [draft, setDraft] = useState(SWARM_START_DRAFT);
  const [pending, setPending] = useState(false);
  const selections = swarmStartModels(draft, fallback);
  const requestedMode =
    draft.runtimeMode ?? config?.settings.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE;
  const mode = clampManagedRuntimeMode(config?.managedPolicy, requestedMode) ?? requestedMode;
  const allowedModes = RUNTIME_MODE_CHOICES.filter(
    (choice) =>
      managedRuntimeModeDenial(config?.managedPolicy, choice.mode) === undefined ||
      choice.mode === mode,
  );
  const ready = swarmStartReady(draft, fallback);

  const submit = async () => {
    const input = swarmStartInput(draft, {
      commandId: CommandId.make(randomUUID()),
      projectId,
      runtimeMode: mode,
      creationSource: "mobile",
      fallback,
    });
    if (input === null || !canStart || pending) return;
    setPending(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      swarmsStart,
      { environmentId, input },
      { reportFailure: false },
    );
    setPending(false);
    if (result._tag === "Success") {
      navigation.replace("Swarm", { environmentId, swarmId: result.value.id });
      return;
    }
    alert(
      mNow(msg("Could not start the swarm")),
      swarmFailureMessage(squashAtomCommandFailure(result), mNow),
    );
  };

  if (project === null) {
    return (
      <SettingsPage lazy>
        <ListMessage
          icon="folder"
          title={m(msg("Project unavailable"))}
          detail={m(msg("It was removed, or its environment is not connected."))}
        />
      </SettingsPage>
    );
  }
  return (
    <SettingsPage lazy>
      <GroupedSection
        title={m(msg({ context: "what a swarm of agents should achieve" })`Goal`)}
        footer={m(
          msg(
            "Each agent runs as its own thread and uses its model like any other thread. They talk to each other in the swarm’s forum, where you can read along and post.",
          ),
        )}
      >
        <FieldRow
          placeholder={m(msg("What should the agents achieve together?"))}
          defaultValue={draft.goal}
          multiline
          maxLength={SWARM_GOAL_MAX_LENGTH}
          onChange={(goal) => setDraft((current) => ({ ...current, goal }))}
        />
      </GroupedSection>
      <GroupedSection
        title={m(msg("Agents"))}
        {...(selections.includes(null)
          ? { footer: m(msg("No model is available. Set up a provider in Settings.")) }
          : {})}
      >
        <ValueRow
          label={m(msg("Number of agents"))}
          value={String(selections.length)}
          chevron="menu"
          disabled={pending}
          menu={
            <MenuOverlay
              items={MEMBER_COUNTS.map((count) => ({
                id: String(count),
                title: String(count),
                group: "agents",
                on: count === selections.length,
              }))}
              onSelect={(id) => setDraft((current) => withSwarmAgentCount(current, Number(id)))}
            />
          }
        />
        {selections.map((selection, index) => {
          const handle = SWARM_DEFAULT_HANDLES[index] ?? "";
          const label =
            selection === null
              ? m(msg("Choose model"))
              : (findModelOption(config, buildModelOptions(config, selection, projectId), selection)
                  ?.label ?? selection.model);
          return (
            <Pressable
              key={handle}
              disabled={pending}
              onPress={() =>
                openModelPickerForDraft({
                  environmentId,
                  projectId,
                  selection,
                  runtimeMode: mode,
                  onSelectModel: (modelSelection) =>
                    setDraft((current) => ({
                      ...current,
                      models: current.models.map((held, at) =>
                        at === index ? modelSelection : held,
                      ),
                    })),
                  onUpdateRuntimeMode: (runtimeMode) =>
                    setDraft((current) => ({ ...current, runtimeMode })),
                })
              }
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 12,
                minHeight: 52,
                paddingLeft: 18,
                paddingRight: 18,
              }}
            >
              <SwarmAvatar handle={handle} ordinal={index} surface={theme.groupedCard} />
              <Text fontSize={17} color={theme.foreground}>
                {handle}
              </Text>
              <Text
                fontSize={15}
                color={theme.secondary}
                numberOfLines={1}
                iosRenderer="label"
                textAlign="end"
                layout={{ flex: 1 }}
              >
                {label}
              </Text>
              <Icon name="chevron.right" size={14} color={theme.tertiary} />
            </Pressable>
          );
        })}
      </GroupedSection>
      <GroupedSection>
        <ValueRow
          label={m(msg("Permissions"))}
          value={m(RUNTIME_MODE_CHOICES.find((choice) => choice.mode === mode)?.label ?? mode)}
          chevron="menu"
          disabled={pending || allowedModes.length <= 1}
          menu={
            <MenuOverlay
              items={allowedModes.map((choice) => ({
                id: choice.mode,
                title: m(choice.label),
                group: "runtime",
                on: choice.mode === mode,
              }))}
              onSelect={(id) => {
                const match = allowedModes.find((choice) => choice.mode === id);
                if (match) setDraft((current) => ({ ...current, runtimeMode: match.mode }));
              }}
            />
          }
        />
        <ValueRow
          label={m(msg("Workspace"))}
          value={m(WORKSPACES.find((choice) => choice.id === draft.workspace)!.label)}
          chevron="menu"
          disabled={pending}
          menu={
            <MenuOverlay
              items={WORKSPACES.map((choice) => ({
                id: choice.id,
                title: m(choice.label),
                group: "workspace",
                on: choice.id === draft.workspace,
              }))}
              onSelect={(id) => {
                const match = WORKSPACES.find((choice) => choice.id === id);
                if (match) setDraft((current) => ({ ...current, workspace: match.id }));
              }}
            />
          }
        />
      </GroupedSection>
      <View>
        <Button
          label={m(msg("Start swarm"))}
          tone="primary"
          fullWidth
          disabled={!ready || !canStart || pending}
          onPress={() => void submit()}
        />
      </View>
    </SettingsPage>
  );
}
