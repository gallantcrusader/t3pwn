import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { useNavigation } from "@react-navigation/native";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { useNowMinuteMs } from "../../lib/clock";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useScheduledTaskEditor } from "../settings/scheduled-task-editor";
import { editDraft } from "../settings/scheduledTaskDraft";
import { formatNextScheduledTaskRun } from "../settings/scheduledTaskPresentation";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import { useReportedCommand } from "./useReportedCommand";

export function ProjectAssessmentSchedules({
  project,
  onRan,
}: {
  readonly project: EnvironmentProject;
  readonly onRan: () => void;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId: project.environmentId, input: {} }),
  );
  const tasks = query.data?.tasks.filter(
    (task) => task.projectId === project.id && task.assessment !== undefined,
  );
  if (tasks === undefined || tasks.length === 0) return null;
  return (
    <SettingsSection title={gt`Recurring assessments`}>
      {tasks.map((task, index) => (
        <View key={task.id} className={index === 0 ? "" : "border-t border-border-subtle"}>
          <ScheduleRow project={project} task={task} onRan={onRan} />
        </View>
      ))}
    </SettingsSection>
  );
}

function ScheduleRow({
  project,
  task,
  onRan,
}: {
  readonly project: EnvironmentProject;
  readonly task: ScheduledTask;
  readonly onRan: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const now = useNowMinuteMs();
  const navigation = useNavigation();
  const { environmentId } = project;
  const { startEditor } = useScheduledTaskEditor();
  const { availableTargets } = useSettingsEnvironmentFilter();
  const environment = availableTargets.find((entry) => entry.environmentId === environmentId);
  const [pending, setPending] = useState(false);
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const failure = gt`Could not update the recurring assessment`;
  const setEnabled = useReportedCommand(serverEnvironment.setScheduledTaskEnabled, failure);
  const runNow = useReportedCommand(serverEnvironment.runScheduledTaskNow, failure);
  const remove = useReportedCommand(serverEnvironment.deleteScheduledTask, failure);
  const act = async (action: "toggle" | "run" | "delete") => {
    setPending(true);
    if (action === "toggle") {
      await setEnabled({ environmentId, input: { id: task.id, enabled: !task.enabled } });
    } else if (action === "run") {
      await runNow({ environmentId, input: { id: task.id } });
      onRan();
    } else {
      await remove({ environmentId, input: { id: task.id } });
    }
    setPending(false);
  };
  return (
    <View className="gap-2 px-4 py-3">
      <View className="flex-row items-center gap-3">
        <View className="min-w-0 flex-1 gap-1">
          <Text textRole="body" className="text-foreground" numberOfLines={1}>
            {task.title}
          </Text>
          <Text className="text-sm text-foreground-muted">
            {!task.enabled
              ? gt`Paused`
              : task.nextRunAt
                ? formatNextScheduledTaskRun(task.nextRunAt, now, m)
                : gt`Not scheduled`}
          </Text>
          <Text className="text-sm text-foreground-muted" numberOfLines={2}>
            {task.assessment?.targets.join(", ")}
          </Text>
        </View>
        <ThemedSwitch
          accessibilityLabel={gt`Enable ${{ title: task.title }}`}
          value={task.enabled}
          disabled={pending || !canOperate}
          onValueChange={() => void act("toggle")}
        />
      </View>
      {task.lastRunError ? (
        <Text className="text-sm text-danger-foreground">
          <T>
            Last run failed: <Var>{task.lastRunError}</Var>
          </T>
        </Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        <Button
          label={gt`Run now`}
          size="compact"
          disabled={pending || !canOperate}
          onPress={() => void act("run")}
        />
        {environment === undefined ? null : (
          <Button
            label={gt`Edit`}
            size="compact"
            disabled={pending || !canOperate}
            onPress={() => {
              startEditor({
                environmentId,
                environmentLabel: environment.label,
                draft: editDraft(task),
              });
              navigation.navigate("SettingsScheduledTaskEdit");
            }}
          />
        )}
        <Button
          label={gt`Delete`}
          tone="text"
          size="compact"
          disabled={pending || !canOperate}
          onPress={() =>
            Dialog.alert(
              gt`Delete recurring assessment?`,
              gt`It stops repeating. Assessments it already created stay.`,
              [
                { text: gt`Cancel`, style: "cancel" },
                { text: gt`Delete`, style: "destructive", onPress: () => void act("delete") },
              ],
            )
          }
        />
      </View>
    </View>
  );
}
