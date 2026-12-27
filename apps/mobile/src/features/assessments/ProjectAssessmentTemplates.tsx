import { useAtomValue } from "@effect/atom-react";
import { weeklyScheduleAt } from "@t3tools/client-runtime/scheduled-task-time-zone";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { AssessmentTemplate } from "@t3tools/contracts/assessmentOperations";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { buildModelOptions } from "../../lib/modelOptions";
import { assessmentOperationsEnvironment, assessmentsEnvironment } from "../../state/assessments";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { SettingsSection } from "../settings/components/SettingsSection";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { ScopeTargetRows, useScopeTargets } from "./ScopeTargetRows";
import { useReportedCommand } from "./useReportedCommand";

/** Starts or schedules an assessment from a template. Templates are edited on the web. */
export function ProjectAssessmentTemplates({
  project,
  onStarted,
}: {
  readonly project: EnvironmentProject;
  readonly onStarted: () => void;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    assessmentOperationsEnvironment.templates({
      environmentId: project.environmentId,
      input: { projectId: project.id },
    }),
  );
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <SettingsSection title={gt`Assessment templates`}>
      {query.data === null ? (
        <View className="p-4">
          {query.error === null ? (
            <Text className="text-foreground-muted">
              <T>Loading templates…</T>
            </Text>
          ) : (
            <Text className="text-danger-foreground">{query.error}</Text>
          )}
        </View>
      ) : (
        query.data.templates.map((template, index) => (
          <View key={template.id} className={index === 0 ? "" : "border-t border-border-subtle"}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: openId === template.id }}
              onPress={() => setOpenId(openId === template.id ? null : template.id)}
              className="gap-1 px-4 py-3 active:opacity-70"
            >
              <Text textRole="body" className="text-foreground">
                {template.name}
              </Text>
              {template.description ? (
                <Text className="text-sm text-foreground-muted">{template.description}</Text>
              ) : null}
            </Pressable>
            {openId === template.id ? (
              <StartFromTemplate
                project={project}
                template={template}
                onDone={() => setOpenId(null)}
                onStarted={onStarted}
              />
            ) : null}
          </View>
        ))
      )}
    </SettingsSection>
  );
}

function StartFromTemplate({
  project,
  template,
  onDone,
  onStarted,
}: {
  readonly project: EnvironmentProject;
  readonly template: AssessmentTemplate;
  readonly onDone: () => void;
  readonly onStarted: () => void;
}) {
  const gt = useGT();
  const { environmentId } = project;
  const config = useEnvironmentServerConfig(environmentId);
  const scopeTargets = useScopeTargets(environmentId, project.id);
  const [chosenTargets, setChosenTargets] = useState<ReadonlyArray<string> | null>(null);
  const targets = chosenTargets ?? scopeTargets;
  const [pending, setPending] = useState<"start" | "schedule" | null>(null);
  const modelSelection = scheduledTaskDefaultModel(config, project);
  const modelLabel =
    buildModelOptions(config, modelSelection, undefined, project.id).find(
      (option) =>
        option.selection.instanceId === modelSelection?.instanceId &&
        option.selection.model === modelSelection.model,
    )?.label ?? modelSelection?.model;
  const scheduledTasks = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const create = useReportedCommand(
    assessmentOperationsEnvironment.createFromTemplate,
    gt`Could not create the assessment`,
  );
  const start = useReportedCommand(
    assessmentsEnvironment.engineStart,
    gt`Could not start the assessment`,
  );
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
  const blocked = pending !== null || modelSelection === null || targets.length === 0;
  const submit = async (action: "start" | "schedule") => {
    if (modelSelection === null) return;
    setPending(action);
    if (action === "schedule") {
      const saved = await schedule({
        environmentId,
        input: {
          title: template.name,
          prompt: template.goalTemplate,
          assessment: { templateId: template.id, revision: template.revision, targets },
          enabled: true,
          schedule: weeklyScheduleAt(new Date(), scheduledTasks.data?.timeZone),
          projectId: project.id,
          threadMode: "new_thread",
          workspaceStrategy: { type: "root" },
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          creationSource: "mobile",
        },
      });
      setPending(null);
      if (saved !== null) onDone();
      return;
    }
    const created = await create({
      environmentId,
      input: {
        templateId: template.id,
        projectId: project.id,
        title: template.name,
        description: "",
        goal: template.goalTemplate,
        targets,
        modelSelection,
      },
    });
    if (created !== null) {
      await start({
        environmentId,
        input: { assessmentId: created.value.id, modelSelection },
      });
      onStarted();
    }
    setPending(null);
    if (created !== null) onDone();
  };
  return (
    <View className="gap-3 pb-4">
      <Text className="px-4 text-sm text-foreground">{template.goalTemplate}</Text>
      <View>
        <ScopeTargetRows
          scopeTargets={scopeTargets}
          selected={targets}
          disabled={pending !== null}
          onChange={setChosenTargets}
        />
      </View>
      <Text className="px-4 text-sm text-foreground-muted">
        {modelLabel === undefined
          ? gt`No models available`
          : gt`Runs with ${{ model: modelLabel }}.`}
      </Text>
      <View className="flex-row flex-wrap gap-2 px-4">
        <Button
          label={gt`Start`}
          tone="primary"
          size="compact"
          loading={pending === "start"}
          disabled={blocked || !canCreate}
          onPress={() => void submit("start")}
        />
        <Button
          label={gt`Repeat weekly`}
          size="compact"
          loading={pending === "schedule"}
          disabled={blocked || !canSchedule || scheduledTasks.data === null}
          onPress={() => void submit("schedule")}
        />
      </View>
    </View>
  );
}
