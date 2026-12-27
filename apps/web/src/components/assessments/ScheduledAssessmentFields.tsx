import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledAssessment } from "@t3tools/contracts/assessmentOperations";
import { T, useGT } from "gt-react";

import { assessmentOperationsEnvironment } from "../../state/assessmentOperations";
import { useEnvironmentQuery } from "../../state/query";
import { PickerField, ScopeTargetsField, useScopeTargets } from "./assessmentFields";

const PROMPT = "prompt";

/** Lets a scheduled task start an assessment from a template instead of sending a prompt. */
export function ScheduledAssessmentFields({
  environmentId,
  projectId,
  value,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly value: ScheduledAssessment | null;
  /** `goal` is set when a template was just picked, and replaces the prompt. */
  readonly onChange: (assessment: ScheduledAssessment | null, goal?: string) => void;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    assessmentOperationsEnvironment.templates({ environmentId, input: { projectId } }),
  );
  const scopeTargets = useScopeTargets(environmentId, projectId);
  const canCreate = useAtomValue(
    assessmentOperationsEnvironment.createFromTemplate.permissionAtom(environmentId),
  );
  const templates = query.data?.templates ?? [];
  const missing =
    value !== null &&
    query.data !== null &&
    !templates.some((template) => template.id === value.templateId);
  return (
    <>
      <PickerField
        label={gt`Each run`}
        value={value?.templateId ?? PROMPT}
        disabled={!canCreate}
        options={[
          { value: PROMPT, label: gt`Sends a prompt` },
          ...templates.map((template) => ({
            value: template.id as string,
            label: gt`Starts an assessment: ${{ template: template.name }}`,
          })),
          ...(missing ? [{ value: value.templateId as string, label: gt`Deleted template` }] : []),
        ]}
        onChange={(next) => {
          if (next === PROMPT) return onChange(null);
          const template = templates.find((entry) => entry.id === next);
          if (template === undefined) return;
          onChange(
            {
              templateId: template.id,
              revision: template.revision,
              targets: value?.targets ?? scopeTargets,
            },
            template.goalTemplate,
          );
        }}
      />
      {query.error ? (
        <p role="alert" className="text-sm text-destructive">
          {query.error}
        </p>
      ) : null}
      {missing ? (
        <p role="status" className="text-sm text-destructive">
          <T>This task's template was deleted, so its runs fail. Pick another one.</T>
        </p>
      ) : null}
      {value === null ? null : (
        <ScopeTargetsField
          scopeTargets={scopeTargets}
          value={value.targets}
          onChange={(targets) => onChange({ ...value, targets })}
        />
      )}
    </>
  );
}
