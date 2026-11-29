import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { createLearningEnvironmentAtoms } from "@t3tools/client-runtime/state/learning";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { connectionAtomRuntime } from "../../../connection/runtime";
import { SettingsSection } from "./SettingsSection";

const learning = createLearningEnvironmentAtoms(connectionAtomRuntime);

export function ProjectLearningSection({ project }: { readonly project: EnvironmentProject }) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [beforeId, setBeforeId] = useState<string | undefined>();
  const target = {
    environmentId: project.environmentId,
    input: { projectId: project.id, query, ...(beforeId ? { beforeId } : {}), limit: 20 },
  };
  const result = useAtomValue(learning.search(target));
  const refresh = useAtomRefresh(learning.search(target));
  const data = AsyncResult.getOrElse(result, () => null);
  return (
    <SettingsSection
      title={gt("Learning · {project}", { project: project.title })}
      footer={gt(
        "Read-only project lessons. Manage lessons and security skills in the web or desktop app.",
      )}
    >
      <View className="gap-3 p-3">
        <AppTextInput
          accessibilityLabel={gt("Search project lessons")}
          placeholder={gt("Search lessons or files")}
          value={draft}
          maxLength={500}
          onChangeText={setDraft}
          onSubmitEditing={() => {
            setQuery(draft);
            setBeforeId(undefined);
          }}
        />
        <View className="flex-row gap-2">
          <Button
            tone="secondary"
            onPress={() => {
              setQuery(draft);
              setBeforeId(undefined);
            }}
            label={gt("Search", { $context: "verb, runs the search" })}
          />
          <Button tone="secondary" onPress={refresh} label={gt("Refresh")} />
        </View>
        {result._tag === "Failure" ? (
          <Text>
            <T>Could not load lessons. Reconnect and refresh.</T>
          </Text>
        ) : data === null ? (
          <Text>
            <T>Loading lessons…</T>
          </Text>
        ) : data.lessons.length === 0 ? (
          <Text>
            <T>No lessons found.</T>
          </Text>
        ) : (
          data.lessons.map((lesson) => (
            <View key={lesson.id} className="gap-2 border-t border-border pt-3">
              <Text selectable>{lesson.text}</Text>
              <Text textRole="footnote">
                <T>
                  <Var>{new Date(lesson.createdAt).toLocaleString()}</Var> · Thread{" "}
                  <Var>{lesson.threadId}</Var>
                </T>
              </Text>
              {lesson.sources.map((source) => (
                <Text
                  key={`${source.file}:${source.startLine}:${source.endLine}`}
                  selectable
                  textRole="footnote"
                >
                  {source.file}:{source.startLine}–{source.endLine}
                </Text>
              ))}
            </View>
          ))
        )}
        {beforeId ? (
          <Button
            tone="secondary"
            onPress={() => setBeforeId(undefined)}
            label={gt("First page")}
          />
        ) : null}
        {data?.nextCursor ? (
          <Button
            tone="secondary"
            onPress={() => setBeforeId(data.nextCursor ?? undefined)}
            label={gt("Next page")}
          />
        ) : null}
      </View>
    </SettingsSection>
  );
}
