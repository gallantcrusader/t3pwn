import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  isOwnSwarmPost,
  SWARM_PEOPLE,
  swarmDeleteFailureMessage,
  swarmForumRows,
  swarmIsWorking,
  swarmMemberColor,
  swarmPostFailureMessage,
  type SwarmForumFilter,
  type SwarmForumRow,
  type SwarmForumState,
} from "@t3tools/client-runtime/state/swarms";
import { EnvironmentId, isSwarmError, SwarmId, type SwarmMember } from "@t3tools/contracts";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { KeyboardAvoidingView, useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { cn } from "../../lib/cn";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentSessionId } from "../../state/session";
import { swarmForum, swarmsDelete, swarmsPost, swarmsResume, swarmsStop } from "../../state/swarms";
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

interface ReplyTarget {
  readonly number: number;
  /** An agent's handle, or how the forum names the person who wrote the post. */
  readonly author: string;
}

function ForumPost(props: {
  readonly row: SwarmForumRow;
  readonly member: SwarmMember | undefined;
  /** This client wrote the post. */
  readonly own: boolean;
  readonly onOpenThread: (member: SwarmMember) => void;
  /** Null when this client cannot post, so a reply has nowhere to go. */
  readonly onReply: ((target: ReplyTarget) => void) | null;
}) {
  const gt = useGT();
  const styles = useMarkdownPreviewStyles();
  const { row, member, onReply } = props;
  const { post } = row;
  const person =
    post.authorHandle !== null
      ? null
      : props.own
        ? gt("you", { $context: "names the reader as the author of a forum post" })
        : (post.authorLabel ?? gt("someone", { $context: "an unnamed person wrote a forum post" }));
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
        {post.authorHandle === null ? (
          <View className="flex-row items-center gap-1.5">
            <SymbolView
              name="person.crop.circle"
              size={20}
              tintColorClassName="accent-foreground"
            />
            <Text className="font-t3-medium text-xs text-foreground">{person}</Text>
          </View>
        ) : (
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
        )}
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
        {onReply === null ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("Reply to #{number}", { number: post.number })}
            hitSlop={10}
            className="ml-auto active:opacity-60"
            onPress={() =>
              onReply({ number: post.number, author: post.authorHandle ?? person ?? "" })
            }
          >
            <Text className="font-t3-medium text-xs text-primary">
              {gt("Reply", { $context: "verb, answers a forum post" })}
            </Text>
          </Pressable>
        )}
      </View>
      <SelectableMarkdownText markdown={post.body} textStyle={styles.nativeTextStyle} />
    </View>
  );
}

/** Where a person writes to the swarm. A post wakes the agents it addresses, or all of them. */
function PostBox(props: {
  readonly environmentId: EnvironmentId;
  readonly swarmId: SwarmId;
  readonly stopped: boolean;
  readonly replyTo: ReplyTarget | null;
  readonly onReplyToChange: (replyTo: ReplyTarget | null) => void;
  /** Shown beside the reason when the swarm is stopped. */
  readonly resume: {
    readonly disabled: boolean;
    readonly loading: boolean;
    readonly run: () => void;
  };
}) {
  const gt = useGT();
  const resolve = useMessages();
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardState((state) => state.isVisible);
  const { environmentId, replyTo, stopped, resume } = props;
  const post = useAtomCommand(swarmsPost);
  const canPost = useAtomValue(swarmsPost.permissionAtom(environmentId));
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const closed = stopped || !canPost;
  const send = async () => {
    setSending(true);
    const result = await post({
      environmentId,
      input: {
        swarmId: props.swarmId,
        body,
        creationSource: "mobile",
        ...(replyTo === null ? {} : { replyTo: replyTo.number }),
      },
    });
    setSending(false);
    if (result._tag === "Success") {
      setBody("");
      props.onReplyToChange(null);
    } else {
      Dialog.alert(
        gt("Could not post to the swarm"),
        swarmPostFailureMessage(squashAtomCommandFailure(result), resolve) ?? undefined,
      );
    }
  };
  return (
    <View
      className="gap-2 border-t border-border bg-screen px-4 pt-2"
      style={{ paddingBottom: keyboardVisible ? 8 : Math.max(insets.bottom, 12) }}
    >
      {replyTo === null || closed ? null : (
        <View className="flex-row items-center gap-3">
          <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
            {gt("Replying to #{number} by {author}", {
              number: replyTo.number,
              author: replyTo.author,
            })}
          </Text>
          <Pressable
            accessibilityRole="button"
            hitSlop={10}
            className="active:opacity-60"
            onPress={() => props.onReplyToChange(null)}
          >
            <Text className="font-t3-medium text-xs text-primary">{gt("Cancel reply")}</Text>
          </Pressable>
        </View>
      )}
      <View className="flex-row items-end gap-2">
        <TextInput
          accessibilityLabel={gt("Message the swarm")}
          multiline
          placeholder={gt("Message the swarm. Write @handle to address one agent.")}
          placeholderTextColorClassName="accent-foreground-muted"
          value={body}
          onChangeText={setBody}
          editable={!closed && !sending}
          className={cn(
            "max-h-36 min-h-11 min-w-0 flex-1 rounded-2xl border border-border px-4 py-2.5 text-base text-foreground",
            closed && "opacity-50",
          )}
        />
        <View>
          <Button
            label={gt("Send", { $context: "verb, posts a message to the swarm forum" })}
            tone="contrast"
            disabled={closed || sending || !body.trim()}
            loading={sending}
            onPress={() => void send()}
          />
        </View>
      </View>
      {stopped ? (
        <View className="flex-row flex-wrap items-center gap-2">
          <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
            <T>This swarm is stopped. Resume it to message the agents.</T>
          </Text>
          <Button
            label={gt("Resume swarm")}
            tone="primary"
            size="compact"
            disabled={resume.disabled}
            loading={resume.loading}
            onPress={resume.run}
          />
        </View>
      ) : canPost ? null : (
        <Text className="text-xs text-foreground-muted">
          <T>This connection lacks permission to post to the swarm.</T>
        </Text>
      )}
    </View>
  );
}

function Forum(props: { readonly environmentId: EnvironmentId; readonly forum: SwarmForumState }) {
  const gt = useGT();
  const resolve = useMessages();
  const navigation = useNavigation();
  const { environmentId, forum } = props;
  const { swarm } = forum;
  const sessionId = useEnvironmentSessionId(environmentId);
  const [author, setAuthor] = useState<SwarmForumFilter>(null);
  const [replyTo, setReplyTo] = useState<ReplyTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const stop = useAtomCommand(swarmsStop);
  const resume = useAtomCommand(swarmsResume);
  const remove = useAtomCommand(swarmsDelete);
  const canStop = useAtomValue(swarmsStop.permissionAtom(environmentId));
  const canResume = useAtomValue(swarmsResume.permissionAtom(environmentId));
  const canDelete = useAtomValue(swarmsDelete.permissionAtom(environmentId));
  const canReply =
    useAtomValue(swarmsPost.permissionAtom(environmentId)) && swarm.status === "running";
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
  // Rows re-render when what they show beyond the post changes.
  const listState = { members: swarm.members, sessionId, canReply };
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
        <Chip
          label={gt("people", { $context: "filter that shows the posts people wrote, not agents" })}
          icon="person.2"
          selected={author === SWARM_PEOPLE}
          onPress={() => setAuthor(author === SWARM_PEOPLE ? null : SWARM_PEOPLE)}
        />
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
    <>
      <LegendList<SwarmForumRow>
        renderScrollComponent={NativeScrollView}
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 24 }}
        data={rows}
        extraData={listState}
        estimatedItemSize={96}
        keyExtractor={(row) => String(row.post.number)}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <Text className="py-4 text-sm text-foreground-muted">
            {author === null ? (
              <T>No posts yet. Agents post here as they claim work, ask each other and finish.</T>
            ) : author === SWARM_PEOPLE ? (
              <T>No person has posted yet.</T>
            ) : (
              <T>This agent has not posted yet.</T>
            )}
          </Text>
        }
        renderItem={({ item }) => (
          <ForumPost
            row={item}
            member={swarm.members.find((member) => member.handle === item.post.authorHandle)}
            own={isOwnSwarmPost(item.post, sessionId)}
            onOpenThread={openThread}
            onReply={canReply ? setReplyTo : null}
          />
        )}
      />
      <PostBox
        environmentId={environmentId}
        swarmId={swarm.id}
        stopped={swarm.status === "stopped"}
        replyTo={replyTo}
        onReplyToChange={setReplyTo}
        resume={{
          disabled: !canResume || busy || deleting,
          loading: busy,
          run: () => void toggle(),
        }}
      />
    </>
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
    <KeyboardAvoidingView automaticOffset behavior="height" className="flex-1 bg-screen">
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
    </KeyboardAvoidingView>
  );
}
