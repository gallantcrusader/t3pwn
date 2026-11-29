import { useAtomValue } from "@effect/atom-react";
import {
  ENGAGEMENT_SCOPE_ENFORCEMENT_NOTE,
  projectEngagementScope,
  projectScopeRevision,
} from "@t3tools/client-runtime/state/engagementScope";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { serverEnvironment } from "../../state/server";

export function EngagementScopeView({
  environmentId,
  projectId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
}) {
  const gt = useGT();
  const m = useMessages();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const scope = projectEngagementScope(settings, projectId);
  const revision = projectScopeRevision(settings, projectId);
  const [expanded, setExpanded] = useState(false);
  if (scope === null && revision === null) return null;
  const changed =
    revision === null
      ? null
      : gt("Revision {revision} · Last changed by {author} on {time}", {
          revision: revision.revision,
          author: revision.changedBy ?? gt("Unknown author"),
          time: new Date(revision.changedAt).toLocaleString(),
        });
  return (
    <View className="px-4 py-2">
      {scope === null ? (
        <Text textRole="footnote">
          <T>Engagement scope removed</T>
        </Text>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
        >
          <Text textRole="footnote">
            <T>
              Engagement scope: <Var>{scope.allowedTargets.length}</Var> authorized targets
            </T>
          </Text>
        </Pressable>
      )}
      {changed === null ? null : (
        <Text textRole="footnote" className="text-foreground-muted">
          {changed}
        </Text>
      )}
      {expanded && scope !== null ? (
        <Text textRole="footnote" className="text-foreground-muted">
          {scope.allowedTargets.length === 0
            ? gt("No targets authorized")
            : scope.allowedTargets.join("\n")}
          {scope.notes ? `\n${scope.notes}` : ""}
          {`\n${m(ENGAGEMENT_SCOPE_ENFORCEMENT_NOTE)} ${gt("Edit in web or desktop project Settings.")}`}
        </Text>
      ) : null}
    </View>
  );
}
