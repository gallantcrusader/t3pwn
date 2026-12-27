import { useAtomValue } from "@effect/atom-react";
import { projectEngagementScope } from "@t3tools/client-runtime/state/engagementScope";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { T } from "gt-react-native";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { serverEnvironment } from "../../state/server";

export function useScopeTargets(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
): ReadonlyArray<string> {
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  if (projectId === null) return [];
  return projectEngagementScope(settings, projectId)?.allowedTargets ?? [];
}

export function ScopeTargetRows(props: {
  readonly scopeTargets: ReadonlyArray<string>;
  readonly selected: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onChange: (targets: ReadonlyArray<string>) => void;
}) {
  // A chosen target that left the scope stays listed so it can be switched off.
  const targets = [...new Set([...props.scopeTargets, ...props.selected])];
  if (targets.length === 0) {
    return (
      <Text className="px-4 py-3 text-sm text-foreground-muted">
        <T>This project has no engagement scope. Add one in project settings on the web first.</T>
      </Text>
    );
  }
  return targets.map((target, index) => (
    <View
      key={target}
      className={
        index === 0
          ? "min-h-12 flex-row items-center gap-3 px-4 py-2"
          : "min-h-12 flex-row items-center gap-3 border-t border-border-subtle px-4 py-2"
      }
    >
      <Text className="min-w-0 flex-1 text-sm text-foreground" numberOfLines={2}>
        {target}
      </Text>
      <ThemedSwitch
        accessibilityLabel={target}
        value={props.selected.includes(target)}
        disabled={props.disabled}
        onValueChange={(on) =>
          props.onChange(
            on ? [...props.selected, target] : props.selected.filter((entry) => entry !== target),
          )
        }
      />
    </View>
  ));
}
