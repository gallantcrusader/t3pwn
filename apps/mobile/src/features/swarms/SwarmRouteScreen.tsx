import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  EMPTY_SWARM_BOARD,
  swarmBoardContestedCount,
  type SwarmBoard,
} from "@t3tools/client-runtime/state/swarmBoard";
import { swarmDraftKey, withSwarmToken } from "@t3tools/client-runtime/state/swarmPosts";
import {
  SWARM_PEOPLE,
  swarmDeleteFailureMessage,
  swarmFailureMessage,
  swarmForumEmptyKind,
  swarmForumHasOlder,
  swarmForumHasUnloaded,
  swarmForumRows,
  swarmStateLabel,
  swarmStatusLabel,
  withOlderSwarmPosts,
  type SwarmForumFilter,
  type SwarmForumRow,
  type SwarmForumState,
} from "@t3tools/client-runtime/state/swarms";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isSwarmError,
  SwarmId,
  type Swarm,
  type SwarmForumPost,
  type SwarmMember,
} from "@t3tools/contracts/swarm";
import {
  CommonActions,
  StackActions,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import { T, useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, View, type TextInputInstance } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";

import { RelativeTime } from "../../components/RelativeTime";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useProject } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentSessionId } from "../../state/session";
import {
  swarmBoard,
  swarmBoardAvailable,
  swarmForum,
  swarmForumPageAvailable,
  swarmsBoardWrite,
  swarmsDelete,
  swarmsForumPage,
  swarmsPost,
  swarmsResume,
  swarmsStop,
} from "../../state/swarms";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  clearComposerDraft,
  getComposerDraftSnapshot,
  setComposerDraftText,
} from "../../state/use-composer-drafts";
import { SwarmAvatar } from "./SwarmAvatar";
import { SwarmBoardList } from "./SwarmBoard";
import { SwarmMediaHost, useSwarmOpen } from "./SwarmMarkdown";
import { SwarmPostBox, type SwarmReplyTarget } from "./SwarmPostBox";
import { SwarmPostContent, useSwarmAuthorName } from "./SwarmPostExtras";

export type SwarmParams = {
  readonly environmentId: string;
  readonly swarmId: string;
  /** The evidence board in place of the forum's posts. Absent shows the forum. */
  readonly view?: "board";
  /** When a claim's page last returned here with a citation: the post box takes the keyboard. */
  readonly cited?: number;
};

function ForumPost(props: {
  readonly environmentId: EnvironmentId;
  readonly swarm: Pick<Swarm, "id" | "members">;
  readonly row: SwarmForumRow;
  /** The loaded posts and the board, for the chips of what this post cites. */
  readonly posts: ReadonlyArray<SwarmForumPost>;
  readonly board: SwarmBoard;
  readonly projectRoot: string;
  readonly sessionId: string | null;
  readonly onOpenThread: (member: SwarmMember) => void;
  /** Null when this client cannot post, so a reply or a citation has nowhere to go. */
  readonly onReply: ((target: SwarmReplyTarget) => void) | null;
  readonly onCite: ((number: number) => void) | null;
  /** Null when this client cannot change the board, or the server keeps none. */
  readonly onAddToBoard: ((number: number) => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const authorName = useSwarmAuthorName();
  const open = useSwarmOpen(false);
  const { environmentId, swarm, row, onReply, onCite, onAddToBoard } = props;
  const { post } = row;
  const { replyTo } = post;
  const member = swarm.members.find((candidate) => candidate.handle === post.authorHandle);
  const author = authorName(post, props.sessionId);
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
            <Text className="font-t3-medium text-xs text-foreground">{author}</Text>
          </View>
        ) : (
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={gt`Open ${{ handle: post.authorHandle }}’s thread`}
            accessibilityValue={
              member === undefined ? undefined : { text: swarmStateLabel(member.state, m) }
            }
            disabled={member === undefined || member.state === "missing"}
            className="flex-row items-center gap-1.5 active:opacity-60"
            onPress={() => {
              if (member !== undefined) props.onOpenThread(member);
            }}
          >
            <SwarmAvatar
              handle={post.authorHandle}
              ordinal={member?.ordinal ?? 0}
              state={member?.state}
            />
            <Text className="font-t3-medium text-xs text-foreground">{post.authorHandle}</Text>
          </Pressable>
        )}
        {replyTo === null ? null : (
          <Pressable
            accessibilityRole="link"
            hitSlop={10}
            className="active:opacity-60"
            onPress={() =>
              open("SwarmPost", {
                environmentId: String(environmentId),
                swarmId: String(swarm.id),
                number: replyTo,
              })
            }
          >
            <Text className="text-xs text-foreground-muted underline">
              {gt`reply to #${{ number: replyTo }}`}
            </Text>
          </Pressable>
        )}
        {row.isNew ? (
          <Text className="font-t3-medium text-xs text-primary">
            {gt({ context: "marks a forum post that arrived since the last visit" })`NEW`}
          </Text>
        ) : null}
        <View className="ml-auto flex-row items-center gap-4">
          {onReply === null ? null : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Reply to #${{ number: post.number }}`}
              hitSlop={10}
              className="active:opacity-60"
              onPress={() => onReply({ number: post.number, author })}
            >
              <Text className="font-t3-medium text-xs text-primary">
                {gt({ context: "verb, answers a forum post" })`Reply`}
              </Text>
            </Pressable>
          )}
          {onCite === null ? null : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Cite #${{ number: post.number }} in your message`}
              hitSlop={10}
              className="active:opacity-60"
              onPress={() => onCite(post.number)}
            >
              <Text className="font-t3-medium text-xs text-primary">
                {gt({ context: "verb, refers to a forum post in a new message" })`Cite`}
              </Text>
            </Pressable>
          )}
          {onAddToBoard === null ? null : (
            <Pressable
              accessibilityRole="button"
              hitSlop={10}
              className="active:opacity-60"
              onPress={() => onAddToBoard(post.number)}
            >
              <Text className="font-t3-medium text-xs text-primary">{gt`Add to board`}</Text>
            </Pressable>
          )}
        </View>
      </View>
      <SwarmPostContent
        environmentId={environmentId}
        swarm={swarm}
        post={post}
        posts={props.posts}
        board={props.board}
        projectRoot={props.projectRoot}
        sessionId={props.sessionId}
      />
    </View>
  );
}

function Forum(props: {
  readonly environmentId: EnvironmentId;
  readonly forum: SwarmForumState;
  readonly view: SwarmParams["view"];
  readonly cited: SwarmParams["cited"];
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigation = useNavigation();
  const { environmentId, forum } = props;
  const { swarm } = forum;
  const sessionId = useEnvironmentSessionId(environmentId);
  const draftKey = swarmDraftKey(environmentId, swarm.id);
  const inputRef = useRef<TextInputInstance>(null);
  const [author, setAuthor] = useState<SwarmForumFilter>(null);
  const [replyTo, setReplyTo] = useState<SwarmReplyTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [older, setOlder] = useState<{
    readonly posts: ReadonlyArray<SwarmForumPost>;
    readonly loading: boolean;
  }>({ posts: [], loading: false });
  const stop = useAtomCommand(swarmsStop);
  const resume = useAtomCommand(swarmsResume);
  const remove = useAtomCommand(swarmsDelete);
  const loadPage = useAtomCommand(swarmsForumPage);
  const canStop = useAtomValue(swarmsStop.permissionAtom(environmentId));
  const canResume = useAtomValue(swarmsResume.permissionAtom(environmentId));
  const canDelete = useAtomValue(swarmsDelete.permissionAtom(environmentId));
  const pagingAvailable = useAtomValue(swarmForumPageAvailable(environmentId));
  const canReply =
    useAtomValue(swarmsPost.permissionAtom(environmentId)) && swarm.status === "running";
  const boardAvailable = useAtomValue(swarmBoardAvailable(environmentId));
  const canWriteBoard = useAtomValue(swarmsBoardWrite.permissionAtom(environmentId));
  // A server without the board reads as the empty board, and no stream is opened for it.
  const boardQuery = useEnvironmentQuery(
    swarmBoard({ environmentId, input: { swarmId: swarm.id } }),
  );
  const board = boardQuery.data ?? EMPTY_SWARM_BOARD;
  const contested = swarmBoardContestedCount(board.claims);
  const showsBoard = boardAvailable && props.view === "board";
  const projectRoot =
    useProject(scopeProjectRef(environmentId, swarm.projectId))?.workspaceRoot ?? "";
  const posts = withOlderSwarmPosts(forum.posts, older.posts);
  const rows = swarmForumRows(posts, { author, seenThrough: forum.openedAt });
  const oldest = posts[0]?.number;
  const hasOlder = swarmForumHasOlder(posts, pagingAvailable);
  const emptyKind = swarmForumEmptyKind(author, swarmForumHasUnloaded(posts));
  const loadOlder = async () => {
    if (oldest === undefined || older.loading) return;
    setOlder((current) => ({ ...current, loading: true }));
    const result = await loadPage({ environmentId, input: { swarmId: swarm.id, before: oldest } });
    if (result._tag === "Success") {
      setOlder((current) => ({
        posts: withOlderSwarmPosts(current.posts, result.value.posts),
        loading: false,
      }));
    } else {
      setOlder((current) => ({ ...current, loading: false }));
      Dialog.alert(
        gt`Could not load older posts`,
        swarmFailureMessage(squashAtomCommandFailure(result), resolve),
      );
    }
  };
  const openThread = (member: SwarmMember) =>
    navigation.dispatch(
      StackActions.push("Thread", scopeThreadRef(environmentId, member.threadId)),
    );
  const toggle = async () => {
    setBusy(true);
    const running = swarm.status === "running";
    const input = { swarmId: swarm.id, creationSource: "mobile" as const };
    const result = await (running
      ? stop({ environmentId, input: { swarmId: swarm.id } })
      : resume({ environmentId, input }));
    setBusy(false);
    if (result._tag !== "Success") {
      Dialog.alert(
        running ? gt`Could not stop the swarm` : gt`Could not resume the swarm`,
        swarmFailureMessage(squashAtomCommandFailure(result), resolve),
      );
    }
  };
  const deleteSwarm = async () => {
    setDeleting(true);
    const result = await remove({ environmentId, input: { swarmId: swarm.id } });
    setDeleting(false);
    if (result._tag === "Success") {
      clearComposerDraft(draftKey);
      if (navigation.isFocused() && navigation.canGoBack()) navigation.goBack();
    } else {
      Dialog.alert(
        gt`Could not delete this swarm`,
        swarmDeleteFailureMessage(squashAtomCommandFailure(result), resolve) ?? undefined,
      );
    }
  };
  const confirmDelete = () =>
    Dialog.confirm({
      title: gt`Delete this swarm?`,
      message: gt`This removes the swarm with its forum, its board and the files uploaded to it. The agents' threads and their work stay.`,
      confirmText: gt`Delete swarm`,
      destructive: true,
      onConfirm: () => void deleteSwarm(),
    });
  const cite = (number: number) => {
    setComposerDraftText(
      draftKey,
      withSwarmToken(getComposerDraftSnapshot(draftKey).text, `#${number}`),
    );
    inputRef.current?.focus();
  };
  const addToBoard = (number: number) =>
    navigation.dispatch(
      StackActions.push("SwarmClaimPick", {
        environmentId: String(environmentId),
        swarmId: String(swarm.id),
        post: number,
      }),
    );
  const canAddToBoard = boardAvailable && canWriteBoard;
  const filtered = swarm.members.find((member) => member.handle === author);
  // Rows re-render when what they show beyond the post changes.
  const listState = {
    members: swarm.members,
    sessionId,
    canReply,
    canAddToBoard,
    posts,
    board,
    projectRoot,
  };
  const boardLabel = gt({ context: "tab: a swarm's evidence board" })`Board`;
  const header = (
    <View className="gap-3 pb-2">
      {boardAvailable ? (
        <View accessibilityRole="tablist" accessibilityLabel={gt`Forum or board`}>
          <SegmentedControl
            role="tab"
            options={[
              { value: "forum", label: gt({ context: "tab: a swarm's forum posts" })`Forum` },
              contested === 0
                ? { value: "board", label: boardLabel }
                : {
                    value: "board",
                    label: `${boardLabel} · ${contested}`,
                    accessibilityLabel: gt`Board, ${{ count: contested }} contested`,
                  },
            ]}
            selected={showsBoard ? "board" : "forum"}
            onSelect={(view) =>
              navigation.dispatch(
                CommonActions.setParams({ view: view === "board" ? "board" : undefined }),
              )
            }
          />
        </View>
      ) : null}
      <View className="gap-1">
        <Text className="font-t3-medium text-sm text-foreground-muted">
          {swarmStatusLabel(swarm, resolve)}
        </Text>
        <Text className="font-t3-bold text-base text-foreground" numberOfLines={4}>
          {swarm.goal}
        </Text>
      </View>
      {swarm.status === "running" ? (
        <Button
          label={gt`Stop swarm`}
          tone="danger"
          size="compact"
          disabled={!canStop || busy || deleting}
          loading={busy}
          onPress={() => void toggle()}
        />
      ) : (
        <View className="flex-row flex-wrap gap-2">
          <Button
            label={gt`Resume swarm`}
            tone="primary"
            size="compact"
            disabled={!canResume || busy || deleting}
            loading={busy}
            onPress={() => void toggle()}
          />
          {canDelete ? (
            <Button
              label={gt`Delete swarm`}
              tone="danger"
              size="compact"
              disabled={busy || deleting}
              loading={deleting}
              onPress={confirmDelete}
            />
          ) : null}
        </View>
      )}
      {showsBoard ? null : (
        <View className="flex-row flex-wrap gap-2">
          <Chip
            label={gt({ context: "filter that shows every agent's posts" })`everyone`}
            selected={author === null}
            onPress={() => setAuthor(null)}
          />
          {swarm.members.map((member) => (
            <Chip
              key={member.handle}
              label={member.handle}
              accessibilityLabel={gt`${{ handle: member.handle }}: ${{ state: swarmStateLabel(member.state, resolve) }}`}
              leading={
                <SwarmAvatar handle={member.handle} ordinal={member.ordinal} state={member.state} />
              }
              selected={author === member.handle}
              onPress={() => setAuthor(author === member.handle ? null : member.handle)}
            />
          ))}
          <Chip
            label={gt({ context: "filter that shows the posts people wrote, not agents" })`people`}
            icon="person.2"
            selected={author === SWARM_PEOPLE}
            onPress={() => setAuthor(author === SWARM_PEOPLE ? null : SWARM_PEOPLE)}
          />
        </View>
      )}
      {showsBoard || filtered === undefined || filtered.state === "missing" ? null : (
        <Button
          label={gt`Open ${{ handle: filtered.handle }}’s thread`}
          tone="text"
          size="compact"
          onPress={() => openThread(filtered)}
        />
      )}
    </View>
  );
  return (
    <>
      {showsBoard ? (
        <SwarmBoardList
          environmentId={environmentId}
          swarmId={swarm.id}
          header={header}
          board={boardQuery.data}
          error={boardQuery.error}
          onRetry={boardQuery.refresh}
          sessionId={sessionId}
        />
      ) : (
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
          ListFooterComponent={
            hasOlder ? (
              <View className="items-center pt-4">
                <Button
                  label={gt`Load older posts`}
                  tone="text"
                  size="compact"
                  loading={older.loading}
                  onPress={() => void loadOlder()}
                />
              </View>
            ) : null
          }
          ListEmptyComponent={
            <Text className="py-4 text-sm text-foreground-muted">
              {emptyKind === "unloaded" ? (
                <T>None of the loaded posts match.</T>
              ) : emptyKind === "none" ? (
                <T>No posts yet. Agents post here as they take work, ask each other and finish.</T>
              ) : emptyKind === "people" ? (
                <T>No person has posted yet.</T>
              ) : (
                <T>This agent has not posted yet.</T>
              )}
            </Text>
          }
          renderItem={({ item }) => (
            <ForumPost
              environmentId={environmentId}
              swarm={swarm}
              row={item}
              posts={posts}
              board={board}
              projectRoot={projectRoot}
              sessionId={sessionId}
              onOpenThread={openThread}
              onReply={canReply ? setReplyTo : null}
              onCite={canReply ? cite : null}
              onAddToBoard={canAddToBoard ? addToBoard : null}
            />
          )}
        />
      )}
      <SwarmPostBox
        environmentId={environmentId}
        swarm={swarm}
        replyTo={replyTo}
        onReplyToChange={setReplyTo}
        inputRef={inputRef}
        cited={props.cited}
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
        title={gt({ context: "page title for one swarm of agents" })`Swarm`}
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
          title={query.error === null ? gt`Loading the forum…` : gt`Could not load this swarm`}
          detail={query.error ?? gt`One moment.`}
        />
      ) : (
        <SwarmMediaHost>
          <Forum
            environmentId={environmentId}
            forum={forum}
            view={route.params.view}
            cited={route.params.cited}
          />
        </SwarmMediaHost>
      )}
    </KeyboardAvoidingView>
  );
}
