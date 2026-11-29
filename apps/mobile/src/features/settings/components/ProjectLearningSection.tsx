import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { createLearningEnvironmentAtoms } from "@t3tools/client-runtime/state/learning";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { LearningSuggestion } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { connectionAtomRuntime } from "../../../connection/runtime";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsSection } from "./SettingsSection";

const learning = createLearningEnvironmentAtoms(connectionAtomRuntime);

function SuggestedLessons({
  project,
  onApprove,
}: {
  readonly project: EnvironmentProject;
  readonly onApprove: () => void;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const pendingTarget = {
    environmentId: project.environmentId,
    input: { projectId: project.id, limit: 10 },
  };
  const discardedTarget = {
    environmentId: project.environmentId,
    input: { projectId: project.id, status: "discarded" as const, limit: 10 },
  };
  const pendingResult = useAtomValue(learning.suggestions(pendingTarget));
  const refreshPending = useAtomRefresh(learning.suggestions(pendingTarget));
  const discardedResult = useAtomValue(learning.suggestions(discardedTarget));
  const refreshDiscarded = useAtomRefresh(learning.suggestions(discardedTarget));
  const approve = useAtomCommand(learning.approveSuggestion);
  const discard = useAtomCommand(learning.discardSuggestion);
  const restore = useAtomCommand(learning.restoreSuggestion);
  const mayReview = useAtomValue(learning.approveSuggestion.permissionAtom(project.environmentId));
  const pending = AsyncResult.getOrElse(pendingResult, () => null);
  const discarded = AsyncResult.getOrElse(discardedResult, () => null)?.suggestions ?? [];
  if (pending === null || (pending.pendingCount === 0 && discarded.length === 0)) return null;
  const run = async (action: Promise<{ readonly _tag: string }>) => {
    setBusy(true);
    const result = await action;
    setBusy(false);
    if (result._tag !== "Success") return;
    refreshPending();
    refreshDiscarded();
    onApprove();
  };
  const row = (suggestion: LearningSuggestion) => {
    const target = {
      environmentId: project.environmentId,
      input: { projectId: project.id, id: suggestion.id },
    };
    return (
      <View key={suggestion.id} className="gap-2 border-t border-border pt-3">
        <Text selectable>{suggestion.text}</Text>
        {suggestion.sources.map((source) => (
          <Text
            key={`${source.file}:${source.startLine}:${source.endLine}`}
            selectable
            textRole="footnote"
          >
            {source.file}:{source.startLine}–{source.endLine}
          </Text>
        ))}
        <View className="flex-row gap-2">
          {suggestion.status === "discarded" ? (
            <Button
              size="compact"
              disabled={!mayReview || busy}
              onPress={() => void run(restore(target))}
              label={gt("Restore")}
            />
          ) : (
            <>
              <Button
                size="compact"
                tone="primary"
                disabled={!mayReview || busy}
                onPress={() => void run(approve(target))}
                label={gt("Approve")}
              />
              <Button
                size="compact"
                disabled={!mayReview || busy}
                onPress={() => void run(discard(target))}
                label={gt("Discard")}
              />
            </>
          )}
        </View>
      </View>
    );
  };
  return (
    <View className="gap-3">
      <Text textRole="headline">
        {gt("Suggested lessons ({count})", { count: pending.pendingCount })}
      </Text>
      {pending.suggestions.map(row)}
      {pending.nextCursor ? (
        <Text textRole="footnote">
          <T>Showing the newest suggestions. Review these to see more.</T>
        </Text>
      ) : null}
      {discarded.length > 0 ? (
        <>
          <Text textRole="footnote">
            <T>Recently discarded</T>
          </Text>
          {discarded.map(row)}
        </>
      ) : null}
    </View>
  );
}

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
        "Review suggested lessons here. Edit lessons, turn suggestions on or off, and manage security skills in the web or desktop app.",
      )}
    >
      <View className="gap-3 p-3">
        <SuggestedLessons project={project} onApprove={refresh} />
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
