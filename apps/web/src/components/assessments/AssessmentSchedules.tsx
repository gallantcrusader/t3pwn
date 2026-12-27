import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { confirmDestructive, useReportedCommand } from "./assessmentFields";

export function AssessmentSchedules({
  project,
  onRan,
}: {
  readonly project: EnvironmentProject;
  readonly onRan: () => void;
}) {
  const query = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId: project.environmentId, input: {} }),
  );
  const tasks = query.data?.tasks.filter(
    (task) => task.projectId === project.id && task.assessment !== undefined,
  );
  if (tasks === undefined || tasks.length === 0) return null;
  return (
    <section className="rounded-lg border">
      <h2 className="border-b px-3 py-2 font-medium">
        <T>Recurring assessments</T>
      </h2>
      <ul className="divide-y">
        {tasks.map((task) => (
          <ScheduleRow
            key={task.id}
            project={project}
            task={task}
            timeZone={query.data?.timeZone}
            onRan={onRan}
          />
        ))}
      </ul>
    </section>
  );
}

function ScheduleRow({
  project,
  task,
  timeZone,
  onRan,
}: {
  readonly project: EnvironmentProject;
  readonly task: ScheduledTask;
  readonly timeZone: string | undefined;
  readonly onRan: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const { environmentId } = project;
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [pending, setPending] = useState(false);
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const failure = gt`Could not update the recurring assessment`;
  const setEnabled = useReportedCommand(serverEnvironment.setScheduledTaskEnabled, failure);
  const runNow = useReportedCommand(serverEnvironment.runScheduledTaskNow, failure);
  const remove = useReportedCommand(serverEnvironment.deleteScheduledTask, failure);
  const act = async (action: "toggle" | "run" | "delete") => {
    if (
      action === "delete" &&
      !(await confirmDestructive(
        gt`Delete "${{ title: task.title }}"?`,
        gt`It stops repeating. Assessments it already created stay.`,
      ))
    ) {
      return;
    }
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
    <li className="flex flex-wrap items-center justify-between gap-3 px-3 py-3">
      <div className="min-w-0 flex-1 space-y-1">
        <p className="truncate text-sm font-medium">{task.title}</p>
        <p className="text-xs text-muted-foreground">
          {scheduleLabel(
            task.schedule,
            timestampFormat,
            timeZone,
            task.nextRunAt,
            messages,
            locale,
          )}{" "}
          ·{" "}
          {!task.enabled ? (
            gt`Paused`
          ) : task.nextRunAt ? (
            <T>
              Next run <ScheduledRelativeLabel value={task.nextRunAt} />
            </T>
          ) : (
            gt`Not scheduled`
          )}{" "}
          · <span className="break-all font-mono">{task.assessment?.targets.join(", ")}</span>
        </p>
        {task.lastRunError ? <p className="text-xs text-destructive">{task.lastRunError}</p> : null}
      </div>
      <div className="flex items-center gap-1">
        <Button
          size="compact"
          variant="ghost"
          disabled={pending || !canOperate}
          onClick={() => void act("run")}
        >
          <T>Run now</T>
        </Button>
        <Button
          size="compact"
          variant="ghost"
          render={
            <Link
              to="/settings/scheduled-tasks"
              search={{ environmentId, taskId: task.id }}
              aria-label={gt`Edit ${{ title: task.title }}`}
            />
          }
        >
          <T>Edit</T>
        </Button>
        <Button
          size="compact"
          variant="ghost-destructive"
          disabled={pending || !canOperate}
          aria-label={gt`Delete ${{ title: task.title }}`}
          onClick={() => void act("delete")}
        >
          <T context="verb, delete the scheduled task">Delete</T>
        </Button>
        <Switch
          checked={task.enabled}
          disabled={pending || !canOperate}
          aria-label={gt`Enable ${{ title: task.title }}`}
          onCheckedChange={() => void act("toggle")}
        />
      </div>
    </li>
  );
}
