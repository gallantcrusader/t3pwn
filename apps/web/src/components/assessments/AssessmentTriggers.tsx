import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EventTrigger } from "@t3tools/contracts/eventTrigger";
import type { NotificationEventType } from "@t3tools/contracts/notification";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import {
  assessmentTriggerDelete,
  assessmentTriggerRunDue,
  assessmentTriggerUpsert,
  assessmentTriggers,
} from "../../state/assessments";
import { assessmentOperationsEnvironment } from "../../state/assessmentOperations";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  confirmDestructive,
  PickerField,
  useModelSelection,
  useReportedCommand,
} from "./assessmentFields";

const EVENT_TYPES = [
  "finding.created",
  "finding.status_changed",
  "assessment.finished",
  "approval.pending",
  "retest.completed",
  "assessment.blocked",
] as const satisfies ReadonlyArray<NotificationEventType>;

export function AssessmentTriggers({ project }: { readonly project: EnvironmentProject }) {
  const gt = useGT();
  const eventOptions = EVENT_TYPES.map((value) => ({
    value,
    label:
      value === "finding.created"
        ? gt`Finding created`
        : value === "finding.status_changed"
          ? gt`Finding status changed`
          : value === "assessment.finished"
            ? gt`Assessment finished`
            : value === "approval.pending"
              ? gt`Approval pending`
              : value === "retest.completed"
                ? gt`Retest completed`
                : gt`Assessment blocked`,
  }));
  const { environmentId } = project;
  const triggersAtom = assessmentTriggers({ environmentId, input: { projectId: project.id } });
  const triggersResult = useAtomValue(triggersAtom);
  const refresh = useAtomRefresh(triggersAtom);
  const triggers = AsyncResult.getOrElse(triggersResult, () => null)?.triggers ?? [];
  const templatesQuery = useEnvironmentQuery(
    assessmentOperationsEnvironment.templates({
      environmentId,
      input: { projectId: project.id },
    }),
  );
  const templates = templatesQuery.data?.templates ?? [];
  const { models, chosen, setModelKey } = useModelSelection(project);
  const [name, setName] = useState("");
  const [eventType, setEventType] = useState<NotificationEventType>("finding.created");
  const [templateKey, setTemplateKey] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const template = templates.find((entry) => entry.id === templateKey) ?? templates[0];
  const upsert = useReportedCommand(assessmentTriggerUpsert, gt`Could not save the event trigger`);
  const remove = useReportedCommand(
    assessmentTriggerDelete,
    gt`Could not delete the event trigger`,
  );
  const runDue = useReportedCommand(assessmentTriggerRunDue, gt`Could not run event triggers`);
  const canCreate = chosen !== undefined && template !== undefined && name.trim().length > 0;

  const create = async () => {
    if (pending || !canCreate || template === undefined || chosen === undefined) return;
    setPending(true);
    const saved = await upsert({
      environmentId,
      input: {
        projectId: project.id,
        name: name.trim(),
        eventType,
        templateId: template.id,
        modelSelection: chosen.selection,
        workerSlots: template.defaultWorkerSlots,
      },
    });
    setPending(false);
    if (saved !== null) {
      setName("");
      refresh();
    }
  };
  const toggle = async (trigger: EventTrigger) => {
    setPending(true);
    await upsert({
      environmentId,
      input: {
        id: trigger.id,
        projectId: trigger.projectId,
        name: trigger.name,
        enabled: !trigger.enabled,
        eventType: trigger.eventType,
        templateId: trigger.templateId,
        modelSelection: trigger.modelSelection,
        workerSlots: trigger.workerSlots,
        ...(trigger.minSeverity === undefined ? {} : { minSeverity: trigger.minSeverity }),
      },
    });
    setPending(false);
    refresh();
  };
  const deleteTrigger = async (trigger: EventTrigger) => {
    if (
      !(await confirmDestructive(
        gt`Delete "${{ name: trigger.name }}"?`,
        gt`It no longer starts assessments from matching events.`,
      ))
    )
      return;
    setPending(true);
    await remove({ environmentId, input: { id: trigger.id } });
    setPending(false);
    refresh();
  };
  const runNow = async () => {
    setPending(true);
    await runDue({ environmentId, input: {} });
    setPending(false);
    refresh();
  };

  return (
    <section className="rounded-lg border">
      <div className="flex items-center justify-between border-b px-3 py-2">
        <h2 className="font-medium">
          <T>Event triggers</T>
        </h2>
        <Button size="compact" variant="ghost" disabled={pending} onClick={() => void runNow()}>
          <T>Check now</T>
        </Button>
      </div>
      <p className="px-3 py-2 text-xs text-muted-foreground">
        <T>Start an assessment from a template when a notification event matches.</T>
      </p>
      <div className="flex flex-wrap items-end gap-2 px-3 pb-3">
        <Input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={gt`Trigger name`}
          className="w-40"
        />
        <PickerField
          label={gt`Event`}
          value={eventType}
          options={eventOptions}
          onChange={(value) => setEventType(value as NotificationEventType)}
        />
        <PickerField
          label={gt`Template`}
          value={template?.id ?? ""}
          options={templates.map((entry) => ({ value: entry.id, label: entry.name }))}
          disabled={templates.length === 0}
          onChange={setTemplateKey}
        />
        <PickerField
          label={gt`Model`}
          value={chosen?.value ?? ""}
          options={models.map((model) => ({ value: model.value, label: model.label }))}
          disabled={models.length === 0}
          onChange={setModelKey}
        />
        <Button size="compact" disabled={pending || !canCreate} onClick={() => void create()}>
          <T>Add trigger</T>
        </Button>
      </div>
      {triggers.length === 0 ? (
        <p className="px-3 pb-3 text-sm text-muted-foreground">
          <T>No event triggers configured.</T>
        </p>
      ) : (
        <ul className="divide-y">
          {triggers.map((trigger) => (
            <li
              key={trigger.id}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
            >
              <span>
                {trigger.name} · {trigger.eventType} · {trigger.enabled ? gt`Enabled` : gt`Paused`}
              </span>
              <span className="flex gap-1">
                <Button
                  size="compact"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => void toggle(trigger)}
                >
                  {trigger.enabled ? <T>Pause</T> : <T>Resume</T>}
                </Button>
                <Button
                  size="compact"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => void deleteTrigger(trigger)}
                >
                  <T>Delete</T>
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
