import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { createFindingsQueries } from "@t3tools/client-runtime/state/findings";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { FindingId } from "@t3tools/contracts/finding";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, plural, part } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { connectionAtomRuntime } from "../../connection/runtime";
import { SettingsSection } from "../settings/components/SettingsSection";

const queries = createFindingsQueries(connectionAtomRuntime);

/** Read-only: the reports merged into a finding, with the thread and time each came from. */
function MergedReports({ project, id }: { project: EnvironmentProject; id: FindingId }) {
  const gt = useGT();
  const result = useAtomValue(
    queries.detail({ environmentId: project.environmentId, input: { projectId: project.id, id } }),
  );
  const finding = AsyncResult.getOrElse(result, () => null);
  if (result._tag === "Failure")
    return (
      <Text className="text-sm text-danger">
        <T>Could not load the merged reports.</T>
      </Text>
    );
  if (finding === null)
    return (
      <Text className="text-sm text-foreground-muted">
        <T>Loading merged reports…</T>
      </Text>
    );
  return (
    <View className="gap-2 pl-3">
      {finding.duplicates.map((duplicate) => (
        <View key={duplicate.id} className="gap-0.5">
          <Text className="text-sm text-foreground">
            {duplicate.threadTitle ??
              (duplicate.threadId === null
                ? gt`Reported outside a thread`
                : gt`Thread unavailable`)}
          </Text>
          <Text className="text-sm text-foreground-muted">
            {duplicate.severity} · {new Date(duplicate.createdAt).toLocaleString()}
          </Text>
        </View>
      ))}
    </View>
  );
}

export function ProjectFindings({ project }: { project: EnvironmentProject }) {
  const gt = useGT();
  const [cursor, setCursor] = useState(0);
  const [expanded, setExpanded] = useState<FindingId | null>(null);
  const atom = queries.list({
    environmentId: project.environmentId,
    input: { projectId: project.id, cursor, limit: 20 },
  });
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const data = AsyncResult.getOrElse(result, () => null);
  return (
    <SettingsSection title={gt`Findings · ${{ project: project.title }}`}>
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
              {finding.assetIds.length === 0 ? null : (
                <Text className="text-xs text-foreground-muted">
                  {gt`Assets: ${{ assets: finding.assetIds.join(", ") }}`}
                </Text>
              )}
              {finding.duplicateCount > 0 ? (
                <View className="items-start">
                  <Button
                    label={gt`${plural({ count: finding.duplicateCount }, { one: part`Also reported ${{ count: finding.duplicateCount }} more time`, other: part`Also reported ${{ count: finding.duplicateCount }} more times` })}`}
                    tone="text"
                    size="compact"
                    onPress={() => setExpanded(expanded === finding.id ? null : finding.id)}
                  />
                </View>
              ) : null}
              {expanded === finding.id ? <MergedReports project={project} id={finding.id} /> : null}
            </View>
          ))
        )}
        <View className="flex-row flex-wrap gap-2">
          <Button
            label={gt`Refresh`}
            tone="text"
            size="compact"
            onPress={refresh}
            disabled={result.waiting}
          />
          <Button
            label={gt({ context: "button that goes to the previous page" })`Previous`}
            tone="text"
            size="compact"
            onPress={() => setCursor(Math.max(0, cursor - 20))}
            disabled={cursor === 0 || result.waiting}
          />
          <Button
            label={gt({ context: "button that goes to the next page" })`Next`}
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
