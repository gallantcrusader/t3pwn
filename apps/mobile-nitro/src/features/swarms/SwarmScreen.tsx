import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { relativeTimeElapsedMs } from "@t3tools/client-runtime/relative-time";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  swarmBoardColumns,
  swarmBoardContestedCount,
  swarmBoardEmptyText,
} from "@t3tools/client-runtime/state/swarmBoard";
import { swarmDraftKey } from "@t3tools/client-runtime/state/swarmPosts";
import {
  isOwnSwarmPost,
  SWARM_PEOPLE,
  swarmDeleteFailureMessage,
  swarmFailureMessage,
  swarmForumEmptyKind,
  swarmForumHasOlder,
  swarmForumHasUnloaded,
  swarmForumRows,
  swarmStatusLabel,
  withOlderSwarmPosts,
  type SwarmForumEmptyKind,
  type SwarmForumFilter,
  type SwarmForumRow,
  type SwarmForumState,
} from "@t3tools/client-runtime/state/swarms";
import {
  isSwarmError,
  type SwarmBoardClaim,
  type SwarmBoardColumn,
  type SwarmForumPost,
  type SwarmId,
  type SwarmMember,
} from "@t3tools/contracts/swarm";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, type Msg } from "gt-i18n";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { List, ListDataSource, type ListRenderers, Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { clearDraftAttachments } from "../../state/composerAttachments.ts";
import { clearComposerDraft } from "../../state/composerDrafts.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession } from "../../state/server.ts";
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
} from "../../state/swarms.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { KeyboardInset } from "../../ui/KeyboardInset.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirm } from "../../ui/uikit.ts";
import { ListMessage, TextButton } from "../forge/ForgeUI.tsx";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";
import {
  sameSwarmClaimRow,
  SwarmBoardHead,
  SwarmClaimCard,
  type SwarmClaimRow,
} from "./SwarmBoard.tsx";
import { addSwarmDraftToken, SwarmComposer, type SwarmReplyTarget } from "./SwarmComposer.tsx";
import { SwarmAvatar } from "./SwarmParts.tsx";
import { SwarmPostByline, SwarmPostContent, swarmPostAuthorName } from "./SwarmPostParts.tsx";

interface ForumPostProps {
  readonly environmentId: EnvironmentId;
  readonly swarmId: SwarmId;
  readonly row: SwarmForumRow;
  readonly member: SwarmMember | undefined;
  /** This client's session, which tells its own posts and the posts they cite from others'. */
  readonly sessionId: string | null;
  readonly nowMs: number;
  readonly onOpenThread: (member: SwarmMember) => void;
  readonly onOpenPost: (number: number) => void;
  /** Null when the swarm takes no post from this client: a reply or a citation has nowhere to go. */
  readonly onReply: ((target: SwarmReplyTarget) => void) | null;
  readonly onCite: ((number: number) => void) | null;
  /** Null when there is no board, or this client cannot change it. */
  readonly onAddToBoard: ((number: number) => void) | null;
}

type ForumRows = {
  block: { readonly node: ReactNode };
  post: ForumPostProps;
  claim: SwarmClaimRow;
};

const forumRenderers: ListRenderers<ForumRows> = {
  block: ({ item }) => item.data.node,
  post: ({ item }) => <ForumPost {...item.data} />,
  claim: ({ item }) => <SwarmClaimCard {...item.data} />,
};

const DEPTH_INDENT = 14;
const POST_META_LAYOUT = {
  flexDirection: "row" as const,
  flexWrap: "wrap" as const,
  alignItems: "center" as const,
  gap: 8,
};
const NO_CLAIMS: ReadonlyArray<SwarmBoardClaim> = [];
const EMPTY_FORUM_TEXT: Record<SwarmForumEmptyKind, string | Msg> = {
  unloaded: msg("None of the loaded posts match."),
  none: msg("No posts yet. Agents post here as they take work, ask each other and finish."),
  people: msg("No person has posted yet."),
  agent: msg("This agent has not posted yet."),
};

function PostAction(props: { readonly label: string; readonly onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable onPress={props.onPress} layout={{ paddingTop: 4, paddingBottom: 4 }}>
      <Text fontSize={12} fontWeight="medium" color={theme.primaryText}>
        {props.label}
      </Text>
    </Pressable>
  );
}

function ForumPost(props: ForumPostProps) {
  const theme = useTheme();
  const m = useMessages();
  const { row, member, onReply, onCite, onAddToBoard } = props;
  const { post } = row;
  const own = isOwnSwarmPost(post, props.sessionId);
  const replyTo = post.replyTo;
  return (
    <View layout={{ flexDirection: "row", marginLeft: row.depth * DEPTH_INDENT }}>
      {row.isNew ? (
        <View
          layout={{ width: 2, marginRight: 8, alignSelf: "stretch" }}
          style={{ background: theme.primaryText }}
        />
      ) : null}
      <View layout={{ flex: 1, minWidth: 0, gap: 6, paddingTop: 12 }}>
        <View layout={POST_META_LAYOUT}>
          <SwarmPostByline
            post={post}
            member={member}
            own={own}
            nowMs={props.nowMs}
            onOpenThread={props.onOpenThread}
          />
          {replyTo === null ? null : (
            <Pressable onPress={() => props.onOpenPost(replyTo)}>
              <Text fontSize={12} color={theme.primaryText}>
                {m(msg`reply to #${{ number: replyTo }}`)}
              </Text>
            </Pressable>
          )}
          {row.isNew ? (
            <Text fontSize={12} fontWeight="medium" color={theme.primaryText}>
              {m(msg({ context: "marks a forum post that arrived since the last visit" })`NEW`)}
            </Text>
          ) : null}
        </View>
        <SwarmPostContent
          environmentId={props.environmentId}
          swarmId={props.swarmId}
          post={post}
          member={member}
          sessionId={props.sessionId}
        />
        {onReply === null && onCite === null && onAddToBoard === null ? null : (
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
            {onReply === null ? null : (
              <PostAction
                label={m(msg({ context: "verb, answers a forum post" })`Reply`)}
                onPress={() =>
                  onReply({ number: post.number, author: swarmPostAuthorName(post, own, m) })
                }
              />
            )}
            {onCite === null ? null : (
              <PostAction
                label={m(
                  msg({
                    context: "verb, puts a forum post's number into the message being written",
                  })`Cite`,
                )}
                onPress={() => onCite(post.number)}
              />
            )}
            {onAddToBoard === null ? null : (
              <PostAction
                label={m(msg("Add to board"))}
                onPress={() => onAddToBoard(post.number)}
              />
            )}
          </View>
        )}
        <View layout={{ height: 1, marginTop: 6 }} style={{ background: theme.separator }} />
      </View>
    </View>
  );
}

function FilterChip(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly onPress: () => void;
  readonly member?: SwarmMember;
  readonly icon?: string;
}) {
  const theme = useTheme();
  const background = props.selected ? theme.foreground : theme.groupedCard;
  const foreground = props.selected ? theme.screen : theme.foreground;
  return (
    <Pressable
      onPress={props.onPress}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        minHeight: 32,
        paddingLeft: 12,
        paddingRight: 12,
      }}
      style={{ background, cornerRadius: 16 }}
    >
      {props.member === undefined ? null : (
        <SwarmAvatar
          handle={props.member.handle}
          ordinal={props.member.ordinal}
          state={props.member.state}
          surface={background}
        />
      )}
      {props.icon === undefined ? null : <Icon name={props.icon} size={15} color={foreground} />}
      <Text fontSize={14} fontWeight="semibold" color={foreground}>
        {props.label}
      </Text>
    </Pressable>
  );
}

function Forum(props: {
  readonly environmentId: EnvironmentId;
  readonly forum: SwarmForumState;
  readonly view: DetailRoutes["Swarm"]["view"];
}) {
  const theme = useTheme();
  const m = useMessages();
  const insets = useSafeArea("left", "right");
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environmentId, forum } = props;
  const { swarm } = forum;
  const sessionId = useAtomValue(
    environmentSession.sessionStateAtom(environmentId),
    (result) => AsyncResult.getOrElse(result, () => null)?.sessionId ?? null,
  );
  const canStop = useAtomValue(swarmsStop.permissionAtom(environmentId));
  const canResume = useAtomValue(swarmsResume.permissionAtom(environmentId));
  const canDelete = useAtomValue(swarmsDelete.permissionAtom(environmentId));
  const canPost = useAtomValue(swarmsPost.permissionAtom(environmentId));
  const [author, setAuthor] = useState<SwarmForumFilter>(null);
  const [replyTo, setReplyTo] = useState<SwarmReplyTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [older, setOlder] = useState<ReadonlyArray<SwarmForumPost>>([]);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const pagingAvailable = useAtomValue(swarmForumPageAvailable(environmentId));
  const nowMs = useNowMinuteMs();
  const running = swarm.status === "running";
  const writable = running && canPost;
  const posts = withOlderSwarmPosts(forum.posts, older);
  const forumRows = swarmForumRows(posts, { author, seenThrough: forum.openedAt });
  const hasOlder = swarmForumHasOlder(posts, pagingAvailable);
  const oldest = posts[0]?.number;
  // Without the board the server keeps no uploads either, so the switch, Attach, "Add to board"
  // and claim chips all go with it. The board is read once here, for the badge and the list.
  const boardAvailable = useAtomValue(swarmBoardAvailable(environmentId));
  const boardAtom = swarmBoard({ environmentId, input: { swarmId: swarm.id } });
  const boardResult = useAtomValue(boardAtom);
  const retryBoard = useAtomRefresh(boardAtom);
  const board = AsyncResult.getOrElse(boardResult, () => null);
  const canChangeBoard = useAtomValue(swarmsBoardWrite.permissionAtom(environmentId));
  const [column, setColumn] = useState<SwarmBoardColumn>("dubious");
  const claims = board?.claims ?? NO_CLAIMS;
  const columns = useMemo(() => swarmBoardColumns(claims), [claims]);
  const contested = swarmBoardContestedCount(claims);
  const showBoard = boardAvailable && props.view === "board";

  const loadOlder = async () => {
    if (oldest === undefined || loadingOlder) return;
    setLoadingOlder(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      swarmsForumPage,
      { environmentId, input: { swarmId: swarm.id, before: oldest } },
      { reportFailure: false },
    );
    setLoadingOlder(false);
    if (result._tag === "Success") {
      setOlder((held) => withOlderSwarmPosts(held, result.value.posts));
      return;
    }
    alert(
      mNow(msg("Could not load older posts")),
      swarmFailureMessage(squashAtomCommandFailure(result), mNow),
    );
  };
  const toggle = async () => {
    setBusy(true);
    const result = await (running
      ? runAtomCommand(
          appAtomRegistry,
          swarmsStop,
          { environmentId, input: { swarmId: swarm.id } },
          { reportFailure: false },
        )
      : runAtomCommand(
          appAtomRegistry,
          swarmsResume,
          { environmentId, input: { swarmId: swarm.id, creationSource: "mobile" } },
          { reportFailure: false },
        ));
    setBusy(false);
    if (result._tag === "Success") return;
    alert(
      running ? mNow(msg("Could not stop the swarm")) : mNow(msg("Could not resume the swarm")),
      swarmFailureMessage(squashAtomCommandFailure(result), mNow),
    );
  };
  const deleteSwarm = async () => {
    const confirmed = await confirm({
      title: mNow(msg("Delete this swarm?")),
      message: mNow(
        msg(
          "This removes the swarm with its forum, its board and the files uploaded to it. The agents' threads and their work stay.",
        ),
      ),
      confirmText: mNow(msg("Delete swarm")),
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      swarmsDelete,
      { environmentId, input: { swarmId: swarm.id } },
      { reportFailure: false },
    );
    setBusy(false);
    if (result._tag === "Success") {
      const draftKey = swarmDraftKey(environmentId, swarm.id);
      clearComposerDraft(draftKey);
      clearDraftAttachments(draftKey, environmentId);
      if (navigation.canGoBack()) navigation.goBack();
      return;
    }
    alert(
      mNow(msg("Could not delete this swarm")),
      swarmDeleteFailureMessage(squashAtomCommandFailure(result), mNow) ?? "",
    );
  };
  const openThread = (member: SwarmMember) =>
    navigation.push("Thread", {
      environmentId,
      threadId: member.threadId,
      title: member.handle,
      subtitle: "",
    });
  const openPost = (number: number) =>
    navigation.push("SwarmPost", { environmentId, swarmId: swarm.id, number });
  const openClaim = (claim: number) =>
    navigation.push("SwarmClaim", { environmentId, swarmId: swarm.id, claim });
  const cite = (number: number) => addSwarmDraftToken(environmentId, swarm.id, `#${number}`);
  const addToBoard = (number: number) =>
    navigation.push("SwarmClaimPicker", { environmentId, swarmId: swarm.id, post: number });

  const boardLabel = m(msg({ context: "view switch: a swarm's evidence board" })`Board`);
  const viewSwitch = (
    <View layout={{ paddingBottom: 12 }}>
      <SegmentedControl
        compact
        options={[
          {
            value: "forum" as const,
            label: m(msg({ context: "view switch: a swarm's forum posts" })`Forum`),
          },
          {
            value: "board" as const,
            label: contested === 0 ? boardLabel : `${boardLabel} (${contested})`,
          },
        ]}
        selected={showBoard ? "board" : "forum"}
        onSelect={(view) => navigation.setParams({ view: view === "board" ? "board" : undefined })}
      />
    </View>
  );
  const filtered = swarm.members.find((member) => member.handle === author);
  const header = (
    <View layout={{ gap: 12, paddingBottom: 8 }}>
      <View layout={{ gap: 4 }}>
        <Text fontSize={14} fontWeight="medium" color={theme.secondary}>
          {swarmStatusLabel(swarm, m)}
        </Text>
        <Text fontSize={16} fontWeight="bold" color={theme.foreground} numberOfLines={4}>
          {swarm.goal}
        </Text>
      </View>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {running ? (
          <Button
            label={m(msg("Stop swarm"))}
            tone="danger"
            compact
            disabled={!canStop || busy}
            onPress={() => void toggle()}
          />
        ) : (
          <>
            <Button
              label={m(msg("Resume swarm"))}
              tone="primary"
              compact
              disabled={!canResume || busy}
              onPress={() => void toggle()}
            />
            {canDelete ? (
              <Button
                label={m(msg("Delete swarm"))}
                tone="danger"
                compact
                disabled={busy}
                onPress={() => void deleteSwarm()}
              />
            ) : null}
          </>
        )}
      </View>
      {running ? (
        canPost ? null : (
          <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
            {m(msg("This connection lacks permission to post to the swarm."))}
          </Text>
        )
      ) : (
        <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
          {m(msg("This swarm is stopped. Resume it to message the agents."))}
        </Text>
      )}
      {showBoard ? null : (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <FilterChip
            label={m(msg({ context: "filter that shows every agent's posts" })`everyone`)}
            selected={author === null}
            onPress={() => setAuthor(null)}
          />
          {swarm.members.map((member) => (
            <FilterChip
              key={member.handle}
              label={member.handle}
              member={member}
              selected={author === member.handle}
              onPress={() => setAuthor(author === member.handle ? null : member.handle)}
            />
          ))}
          <FilterChip
            label={m(
              msg({ context: "filter that shows the posts people wrote, not agents" })`people`,
            )}
            icon="person.2"
            selected={author === SWARM_PEOPLE}
            onPress={() => setAuthor(author === SWARM_PEOPLE ? null : SWARM_PEOPLE)}
          />
        </View>
      )}
      {showBoard || filtered === undefined || filtered.state === "missing" ? null : (
        <Button
          label={m(msg`Open ${{ handle: filtered.handle }}’s thread`)}
          tone="text"
          compact
          onPress={() => openThread(filtered)}
        />
      )}
    </View>
  );
  const note = (key: string, text: string, action?: ReactNode) => ({
    type: "block" as const,
    key,
    data: {
      node: (
        <View layout={{ alignItems: "flex-start", gap: 4, paddingTop: 16, paddingBottom: 16 }}>
          <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
            {text}
          </Text>
          {action}
        </View>
      ),
    },
  });
  const boardRows =
    board === null
      ? [
          boardResult._tag === "Failure"
            ? note(
                "board-failed",
                m(msg("The board could not be loaded.")),
                <Button label={m(msg("Retry"))} tone="text" compact onPress={retryBoard} />,
              )
            : note("board-loading", m(msg("Loading the board…"))),
        ]
      : [
          {
            type: "block" as const,
            key: "board-head",
            data: {
              node: (
                <SwarmBoardHead
                  environmentId={environmentId}
                  swarmId={swarm.id}
                  counts={{
                    fact: columns.fact.length,
                    dubious: columns.dubious.length,
                    false: columns.false.length,
                  }}
                  column={column}
                  onColumn={setColumn}
                />
              ),
            },
          },
          ...(columns[column].length === 0
            ? [
                note(
                  "board-empty",
                  claims.length === 0
                    ? m(
                        msg(
                          "No claims yet. Agents put what they conclude here, with the evidence for it.",
                        ),
                      )
                    : swarmBoardEmptyText(column, m),
                ),
              ]
            : columns[column].map((claim) => ({
                type: "claim" as const,
                key: `claim:${claim.number}`,
                data: { claim, sessionId, onOpen: openClaim },
              }))),
        ];
  const postRows = [
    ...(forumRows.length === 0
      ? [
          note(
            "empty",
            m(EMPTY_FORUM_TEXT[swarmForumEmptyKind(author, swarmForumHasUnloaded(posts))]),
          ),
        ]
      : forumRows.map((row) => ({
          type: "post" as const,
          key: `post:${row.post.number}`,
          data: {
            environmentId,
            swarmId: swarm.id,
            row,
            member: swarm.members.find((member) => member.handle === row.post.authorHandle),
            sessionId,
            nowMs,
            onOpenThread: openThread,
            onOpenPost: openPost,
            onReply: writable ? setReplyTo : null,
            onCite: writable ? cite : null,
            // A board edit wakes nobody, so a stopped swarm's posts can still go on the board.
            onAddToBoard: boardAvailable && canChangeBoard ? addToBoard : null,
          },
        }))),
    ...(hasOlder
      ? [
          {
            type: "block" as const,
            key: "older",
            data: {
              node: (
                <TextButton
                  label={m(msg("Load older posts"))}
                  busy={loadingOlder}
                  onPress={() => void loadOlder()}
                />
              ),
            },
          },
        ]
      : []),
  ];

  const [rows] = useState(
    () =>
      new ListDataSource<ForumRows>({
        isContentEqualByType: {
          block: (left, right) => left.data.node === right.data.node,
          // The handlers only reach state setters, the draft store and the navigator, so a kept
          // cell's are current. A post never changes, so its object stands for its body, uploads
          // and files; what it cites is read where the chips are drawn.
          post: (left, right) =>
            left.data.row.post === right.data.row.post &&
            left.data.row.depth === right.data.row.depth &&
            left.data.row.isNew === right.data.row.isNew &&
            left.data.member === right.data.member &&
            left.data.sessionId === right.data.sessionId &&
            (left.data.onReply === null) === (right.data.onReply === null) &&
            (left.data.onCite === null) === (right.data.onCite === null) &&
            (left.data.onAddToBoard === null) === (right.data.onAddToBoard === null) &&
            // Equal for an unchanged time label, so a minute tick rebinds only the rows it changes.
            (left.data.nowMs === right.data.nowMs ||
              relativeTimeElapsedMs(left.data.row.post.createdAt, left.data.nowMs) ===
                relativeTimeElapsedMs(right.data.row.post.createdAt, right.data.nowMs)),
          claim: (left, right) => sameSwarmClaimRow(left.data, right.data),
        },
      }),
  );
  // The native List owns its rows outside React, so each render hands it the current ones.
  useEffect(() => {
    rows.replaceData([
      ...(boardAvailable
        ? [{ type: "block" as const, key: "view", data: { node: viewSwitch } }]
        : []),
      { type: "block", key: "header", data: { node: header } },
      ...(showBoard ? boardRows : postRows),
    ]);
  });

  return (
    // Native keyboard avoidance: the post box (last child) rides the keyboard. The list and the
    // box stay mounted while the swarm is stopped, which keeps the scroll position and a draft.
    <KeyboardInset layout={{ flex: 1 }}>
      <List
        dataSource={rows}
        renderers={forumRenderers}
        estimatedItemSize={96}
        contentPadding={{
          left: insets.left + 20,
          right: insets.right + 20,
          top: 16,
          // KeyboardInset covers the post box up to its top edge; this is the gap above it.
          bottom: 16,
        }}
        layout={{ flex: 1 }}
        style={{ background: theme.screen }}
      />
      <SwarmComposer
        environmentId={environmentId}
        swarm={swarm}
        writable={writable}
        attach={boardAvailable}
        replyTo={replyTo}
        onClearReply={() => setReplyTo(null)}
      />
    </KeyboardInset>
  );
}

/**
 * apps/mobile's SwarmRouteScreen: one swarm's forum or its evidence board, its agents, and where a
 * person posts.
 */
export function SwarmScreen() {
  const theme = useTheme();
  const m = useMessages();
  const { environmentId, swarmId, view } = useRoute().params as DetailRoutes["Swarm"];
  const result = useAtomValue(swarmForum({ environmentId, input: { swarmId } }));
  const failure = result._tag === "Failure" ? Cause.squash(result.cause) : null;
  // A swarm that is gone fails the stream but leaves its last forum behind as the previous value.
  const forum =
    isSwarmError(failure) && failure.reason === "not-found"
      ? null
      : AsyncResult.getOrElse(result, () => null);
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      {forum === "deleted" ? (
        <ListMessage icon="trash" title={m(msg("This swarm was deleted."))} />
      ) : forum !== null ? (
        <Forum environmentId={environmentId} forum={forum} view={view} />
      ) : result._tag === "Failure" ? (
        <ListMessage
          icon="exclamationmark.triangle"
          title={m(msg("Could not load this swarm"))}
          detail={swarmFailureMessage(failure, m)}
        />
      ) : (
        <ListMessage
          icon="ellipsis"
          title={m(msg("Loading the forum…"))}
          detail={m(msg("One moment."))}
        />
      )}
    </View>
  );
}
