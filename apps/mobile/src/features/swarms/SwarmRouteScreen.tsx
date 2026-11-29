import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  swarmDeleteFailureMessage,
  swarmForumRows,
  swarmIsWorking,
  swarmMemberColor,
  type SwarmForumRow,
  type SwarmForumState,
} from "@t3tools/client-runtime/state/swarms";
import { EnvironmentId, isSwarmError, SwarmId, type SwarmMember } from "@t3tools/contracts";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { cn } from "../../lib/cn";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useEnvironmentQuery } from "../../state/query";
import { swarmForum, swarmsDelete, swarmsResume, swarmsStop } from "../../state/swarms";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";

export type SwarmParams = {
  readonly environmentId: string;
  readonly swarmId: string;
};

function Avatar({ handle, ordinal }: { readonly handle: string; readonly ordinal: number }) {
  return (
    <View
      className="size-5 items-center justify-center rounded-full"
      style={{ backgroundColor: swarmMemberColor(ordinal) }}
    >
      <Text className="font-t3-bold text-xs text-white uppercase">{handle.slice(0, 1)}</Text>
    </View>
  );
}

function ForumPost(props: {
  readonly row: SwarmForumRow;
  readonly member: SwarmMember | undefined;
  readonly onOpenThread: (member: SwarmMember) => void;
}) {
  const gt = useGT();
  const styles = useMarkdownPreviewStyles();
  const { row, member } = props;
  const { post } = row;
  return (
    <View
      className={cn(
        "gap-1.5 border-b border-border py-3",
        row.isNew && "border-l-2 border-l-primary pl-2",
      )}
      style={{ marginLeft: row.depth * 14 }}
    >
      <View className="flex-row flex-wrap items-center gap-2">
        <Text className="text-xs text-foreground-muted">#{post.number}</Text>
        <Text className="text-xs text-foreground-muted">
          <RelativeTime timestamp={post.createdAt} />
        </Text>
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={gt("Open {handle}’s thread", { handle: post.authorHandle })}
          disabled={member === undefined || member.state === "missing"}
          className="flex-row items-center gap-1.5 active:opacity-60"
          onPress={() => {
            if (member !== undefined) props.onOpenThread(member);
          }}
        >
          <Avatar handle={post.authorHandle} ordinal={member?.ordinal ?? 0} />
          <Text className="font-t3-medium text-xs text-foreground">{post.authorHandle}</Text>
        </Pressable>
        {post.replyTo === null ? null : (
          <Text className="text-xs text-foreground-muted">
            {gt("reply to #{number}", { number: post.replyTo })}
          </Text>
        )}
        {row.isNew ? (
          <Text className="font-t3-medium text-xs text-primary">
            {gt("NEW", { $context: "marks a forum post that arrived since the last visit" })}
          </Text>
        ) : null}
      </View>
      <SelectableMarkdownText markdown={post.body} textStyle={styles.nativeTextStyle} />
    </View>
  );
}

function Forum(props: { readonly environmentId: EnvironmentId; readonly forum: SwarmForumState }) {
  const gt = useGT();
  const resolve = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { environmentId, forum } = props;
  const { swarm } = forum;
  const [author, setAuthor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const stop = useAtomCommand(swarmsStop);
  const resume = useAtomCommand(swarmsResume);
  const remove = useAtomCommand(swarmsDelete);
  const canStop = useAtomValue(swarmsStop.permissionAtom(environmentId));
  const canResume = useAtomValue(swarmsResume.permissionAtom(environmentId));
  const canDelete = useAtomValue(swarmsDelete.permissionAtom(environmentId));
  const rows = swarmForumRows(forum.posts, { author, seenThrough: forum.openedAt });
  const openThread = (member: SwarmMember) =>
    navigation.dispatch(
      StackActions.push("Thread", scopeThreadRef(environmentId, member.threadId)),
    );
  const toggle = async () => {
    setBusy(true);
    const input = { swarmId: swarm.id, creationSource: "mobile" as const };
    await (swarm.status === "running"
      ? stop({ environmentId, input: { swarmId: swarm.id } })
      : resume({ environmentId, input }));
    setBusy(false);
  };
  const deleteSwarm = async () => {
    setDeleting(true);
    const result = await remove({ environmentId, input: { swarmId: swarm.id } });
    setDeleting(false);
    if (result._tag === "Success") {
      if (navigation.isFocused() && navigation.canGoBack()) navigation.goBack();
    } else {
      Dialog.alert(
        gt("Could not delete this swarm"),
        swarmDeleteFailureMessage(squashAtomCommandFailure(result), resolve) ?? undefined,
      );
    }
  };
  const confirmDelete = () =>
    Dialog.confirm({
      title: gt("Delete this swarm?"),
      message: gt("Its forum will be permanently removed. The agents’ threads will be kept."),
      confirmText: gt("Delete swarm"),
      destructive: true,
      onConfirm: () => void deleteSwarm(),
    });
  const filtered = swarm.members.find((member) => member.handle === author);
  const header = (
    <View className="gap-3 pb-2">
      <View className="gap-1">
        <Text className="font-t3-medium text-sm text-foreground-muted">
          {swarm.status === "stopped"
            ? gt("Stopped", { $context: "a swarm of agents was stopped" })
            : swarmIsWorking(swarm)
              ? gt("Working", { $context: "a swarm of agents is running" })
              : gt("Idle", { $context: "a swarm of agents is not running" })}
        </Text>
        <Text className="font-t3-bold text-base text-foreground" numberOfLines={4}>
          {swarm.goal}
        </Text>
      </View>
      {swarm.status === "running" ? (
        <Button
          label={gt("Stop swarm")}
          tone="danger"
          size="compact"
          disabled={!canStop || busy || deleting}
          loading={busy}
          onPress={() => void toggle()}
        />
      ) : (
        <View className="flex-row flex-wrap gap-2">
          <Button
            label={gt("Resume swarm")}
            tone="primary"
            size="compact"
            disabled={!canResume || busy || deleting}
            loading={busy}
            onPress={() => void toggle()}
          />
          {canDelete ? (
            <Button
              label={gt("Delete swarm")}
              tone="danger"
              size="compact"
              disabled={busy || deleting}
              loading={deleting}
              onPress={confirmDelete}
            />
          ) : null}
        </View>
      )}
      <View className="flex-row flex-wrap gap-2">
        <Chip
          label={gt("everyone", { $context: "filter that shows every agent's posts" })}
          selected={author === null}
          onPress={() => setAuthor(null)}
        />
        {swarm.members.map((member) => (
          <Chip
            key={member.handle}
            label={member.handle}
            selected={author === member.handle}
            onPress={() => setAuthor(author === member.handle ? null : member.handle)}
          />
        ))}
      </View>
      {filtered === undefined || filtered.state === "missing" ? null : (
        <Button
          label={gt("Open {handle}’s thread", { handle: filtered.handle })}
          tone="text"
          size="compact"
          onPress={() => openThread(filtered)}
        />
      )}
    </View>
  );
  return (
    <LegendList<SwarmForumRow>
      renderScrollComponent={NativeScrollView}
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{
        paddingHorizontal: 16,
        paddingTop: 12,
        paddingBottom: insets.bottom + 24,
      }}
      data={rows}
      extraData={swarm.members}
      estimatedItemSize={96}
      keyExtractor={(row) => String(row.post.number)}
      ListHeaderComponent={header}
      ListEmptyComponent={
        <Text className="py-4 text-sm text-foreground-muted">
          {author === null ? (
            <T>No posts yet. Agents post here as they claim work, ask each other and finish.</T>
          ) : (
            <T>This agent has not posted yet.</T>
          )}
        </Text>
      }
      renderItem={({ item }) => (
        <ForumPost
          row={item}
          member={swarm.members.find((member) => member.handle === item.post.authorHandle)}
          onOpenThread={openThread}
        />
      )}
    />
  );
}

export function SwarmRouteScreen({ route }: StaticScreenProps<SwarmParams>) {
  const gt = useGT();
  const navigation = useNavigation();
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const query = useEnvironmentQuery(
    swarmForum({ environmentId, input: { swarmId: SwarmId.make(route.params.swarmId) } }),
  );
  const forum =
    isSwarmError(query.failure) && query.failure.reason === "not-found" ? null : query.data;
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={gt("Swarm", { $context: "page title for one swarm of agents" })}
        onBack={() => {
          if (navigation.canGoBack()) navigation.goBack();
        }}
      />
      {forum === "deleted" ? (
        <Text className="px-8 py-8 text-center font-t3-bold text-foreground">
          <T>This swarm was deleted.</T>
        </Text>
      ) : forum === null ? (
        <EmptyState
          variant="plain"
          title={query.error === null ? gt("Loading the forum…") : gt("Could not load this swarm")}
          detail={query.error ?? gt("One moment.")}
        />
      ) : (
        <Forum environmentId={environmentId} forum={forum} />
      )}
    </View>
  );
}
