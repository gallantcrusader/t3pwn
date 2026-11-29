import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { createFindingsQueries } from "@t3tools/client-runtime/state/findings";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { connectionAtomRuntime } from "../../connection/runtime";
import { SettingsSection } from "../settings/components/SettingsSection";

const queries = createFindingsQueries(connectionAtomRuntime);

export function ProjectFindings({ project }: { project: EnvironmentProject }) {
  const gt = useGT();
  const [cursor, setCursor] = useState(0);
  const atom = queries.list({
    environmentId: project.environmentId,
    input: { projectId: project.id, cursor, limit: 20 },
  });
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const data = AsyncResult.getOrElse(result, () => null);
  return (
    <SettingsSection title={gt("Findings · {project}", { project: project.title })}>
      <View className="gap-3 p-4">
        {result._tag === "Failure" ? (
          <Text className="text-danger">
            <T>Could not load findings. Refresh to try again.</T>
          </Text>
        ) : data === null ? (
          <Text>
            <T>Loading findings…</T>
          </Text>
        ) : data.findings.length === 0 ? (
          <Text>
            <T>No findings.</T>
          </Text>
        ) : (
          data.findings.map((finding) => (
            <View key={finding.id} className="gap-1 border-b border-border pb-3">
              <Text className="text-sm text-foreground-muted">
                {finding.severity} · {finding.status}
              </Text>
              <Text className="font-t3-medium text-foreground">{finding.title}</Text>
            </View>
          ))
        )}
        <View className="flex-row flex-wrap gap-2">
          <Button
            label={gt("Refresh")}
            tone="text"
            size="compact"
            onPress={refresh}
            disabled={result.waiting}
          />
          <Button
            label={gt("Previous", { $context: "button that goes to the previous page" })}
            tone="text"
            size="compact"
            onPress={() => setCursor(Math.max(0, cursor - 20))}
            disabled={cursor === 0 || result.waiting}
          />
          <Button
            label={gt("Next", { $context: "button that goes to the next page" })}
            tone="text"
            size="compact"
            onPress={() => {
              if (data?.nextCursor != null) setCursor(data.nextCursor);
            }}
            disabled={data?.nextCursor == null || result.waiting}
          />
        </View>
      </View>
    </SettingsSection>
  );
}
