import { useAtomValue } from "@effect/atom-react";
import { projectEngagementScope } from "@t3tools/client-runtime/state/engagementScope";
import {
  type AtomCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { AssessmentCategory } from "@t3tools/contracts/assessment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { type Msg, T, msg, useGT } from "gt-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentProviders } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Checkbox } from "../ui/checkbox";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { stackedThreadToast, toastManager } from "../ui/toast";

export const CATEGORY_LABELS: Record<AssessmentCategory, string | Msg> = {
  web: msg({ context: "assessment category" })`Web`,
  api: msg({ context: "assessment category" })`API`,
  network: msg({ context: "assessment category" })`Network`,
  cloud: msg({ context: "assessment category" })`Cloud`,
  mobile: msg({ context: "assessment category" })`Mobile`,
  other: msg({ context: "assessment category" })`Other`,
};
export const CATEGORIES = Object.keys(CATEGORY_LABELS) as ReadonlyArray<AssessmentCategory>;

export const parseTags = (text: string): ReadonlyArray<string> => [
  ...new Set(
    text
      .split(",")
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0),
  ),
];

export const downloadText = (filename: string, content: string, type: string) => {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
};

export const downloadBase64 = (filename: string, contentBase64: string, type: string) => {
  const binary = atob(contentBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
};

export const confirmDestructive = async (title: string, detail: string) => {
  const message = `${title}\n${detail}`;
  return (
    (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message)
  );
};

/** Runs a command and shows its failure. Resolves null when it did not succeed. */
export function useReportedCommand<A, E, W>(command: AtomCommand<W, A, E>, failureTitle: string) {
  const run = useAtomCommand(command);
  return async (value: W): Promise<{ readonly value: A } | null> => {
    const result = await run(value);
    if (result._tag === "Success") return { value: result.value };
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: failureTitle,
          description: failure instanceof Error ? failure.message : String(failure),
        }),
      );
    }
    return null;
  };
}

export interface ModelOption {
  readonly value: string;
  readonly label: string;
  readonly selection: ModelSelection;
}

export const modelOptionKey = (selection: Pick<ModelSelection, "instanceId" | "model">) =>
  `${selection.instanceId}/${selection.model}`;

export function useModelSelection(project: EnvironmentProject) {
  const providers = useEnvironmentProviders().get(project.environmentId) ?? [];
  const settings = useEnvironmentSettings(project.environmentId);
  const models: ReadonlyArray<ModelOption> = providers
    .filter((provider) => provider.availability !== "unavailable")
    .flatMap((provider) =>
      provider.models.map((model) => ({
        value: `${provider.instanceId}/${model.slug}`,
        label: `${provider.displayName ?? provider.driver} · ${model.name}`,
        selection: { instanceId: provider.instanceId, model: model.slug } as ModelSelection,
      })),
    );
  const defaultSelection = project.defaultModelSelection ?? settings.defaultModelSelection;
  const [modelKey, setModelKey] = useState(
    defaultSelection ? modelOptionKey(defaultSelection) : "",
  );
  const chosen = models.find((model) => model.value === modelKey) ?? models[0];
  return { models, setModelKey, chosen };
}

export function PickerField({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly disabled?: boolean;
  readonly onChange: (value: string) => void;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <span className="block text-sm">{label}</span>
      <Select
        value={value}
        disabled={disabled === true}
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

export function useScopeTargets(
  environmentId: EnvironmentId,
  projectId: ProjectId,
): ReadonlyArray<string> {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  return projectEngagementScope(config?.settings, projectId)?.allowedTargets ?? [];
}

/** Picks from the engagement scope. A chosen target the scope no longer lists stays visible. */
export function ScopeTargetsField({
  scopeTargets,
  value,
  disabled,
  onChange,
}: {
  readonly scopeTargets: ReadonlyArray<string>;
  readonly value: ReadonlyArray<string>;
  readonly disabled?: boolean;
  readonly onChange: (targets: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const extra = value.filter((target) => !scopeTargets.includes(target));
  const options = [...scopeTargets, ...extra];
  return (
    <fieldset className="min-w-0 space-y-1" disabled={disabled}>
      <legend className="text-sm">
        <T>Targets</T>
      </legend>
      {options.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>This project has no engagement scope. Add one in the project's settings first.</T>
        </p>
      ) : (
        <div className="max-h-48 divide-y overflow-y-auto rounded-md border">
          {options.map((target) => (
            <label key={target} className="flex items-center gap-2 px-3 py-2 text-sm">
              <Checkbox
                checked={value.includes(target)}
                onCheckedChange={(checked) =>
                  onChange(checked ? [...value, target] : value.filter((entry) => entry !== target))
                }
              />
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{target}</span>
              {extra.includes(target) ? (
                <span className="shrink-0 text-xs text-muted-foreground">
                  {gt`Not in the scope list`}
                </span>
              ) : null}
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}
