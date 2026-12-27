import { useAtomValue } from "@effect/atom-react";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { EMPTY_SWARM_BOARD, swarmBoardColumnLabel } from "@t3tools/client-runtime/state/swarmBoard";
import {
  swarmAuthorWorkspace,
  swarmPostExcerpt,
  swarmPostFileIsImage,
  swarmPostLookup,
  swarmPostReferences,
  type SwarmPostReferences,
} from "@t3tools/client-runtime/state/swarmPosts";
import { isOwnSwarmPost } from "@t3tools/client-runtime/state/swarms";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { SwarmForumPost, SwarmId, SwarmMember, SwarmPostFile } from "@t3tools/contracts/swarm";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Image, Text, View } from "nitro-ui-renderer";
import type { View as NativeView } from "nitro-ui-renderer/hybrids";

import { type MessageResolver, useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { useAssetUrl } from "../../state/assets.ts";
import { swarmBoard, swarmForum } from "../../state/swarms.ts";
import { fileIconName, Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { imageLoaderFor } from "../../ui/RemoteImage.tsx";
import { useTheme } from "../../ui/theme.ts";
import {
  AttachmentFileCard,
  AttachmentImage,
  FILE_CARD_WIDTH,
  isImageAttachment,
} from "../thread/MessageAttachments.tsx";
import { SwarmMarkdown } from "./SwarmMarkdown.tsx";
import { SwarmAvatar } from "./SwarmParts.tsx";

/** How the forum names a post's author: an agent's handle, or the person as this client sees one. */
export function swarmPostAuthorName(
  post: Pick<SwarmForumPost, "authorHandle" | "authorLabel">,
  own: boolean,
  resolve: MessageResolver,
): string {
  if (post.authorHandle !== null) return post.authorHandle;
  if (own) return resolve(msg({ context: "names the reader as the author of a forum post" })`you`);
  return (
    post.authorLabel ?? resolve(msg({ context: "an unnamed person wrote a forum post" })`someone`)
  );
}

const AUTHOR_LAYOUT = { flexDirection: "row" as const, alignItems: "center" as const, gap: 6 };

/** A post's number, age and author, for a row that lays them out. The avatar opens the thread. */
export function SwarmPostByline(props: {
  readonly post: SwarmForumPost;
  readonly member: SwarmMember | undefined;
  /** This client wrote the post. */
  readonly own: boolean;
  readonly nowMs: number;
  readonly onOpenThread: (member: SwarmMember) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { post, member } = props;
  return (
    <>
      <Text fontSize={12} color={theme.secondary}>{`#${post.number}`}</Text>
      <Text fontSize={12} color={theme.secondary}>
        {formatCompactRelativeTime(post.createdAt, m, props.nowMs)}
      </Text>
      {post.authorHandle === null ? (
        <View layout={AUTHOR_LAYOUT}>
          <Icon name="person.crop.circle" size={20} color={theme.foreground} />
          <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
            {swarmPostAuthorName(post, props.own, m)}
          </Text>
        </View>
      ) : (
        <Pressable
          disabled={member === undefined || member.state === "missing"}
          onPress={() => {
            if (member !== undefined) props.onOpenThread(member);
          }}
          layout={AUTHOR_LAYOUT}
        >
          <SwarmAvatar
            handle={post.authorHandle}
            ordinal={member?.ordinal ?? 0}
            {...(member === undefined ? {} : { state: member.state })}
          />
          <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
            {post.authorHandle}
          </Text>
        </Pressable>
      )}
    </>
  );
}

const THUMBNAIL = 72;
const THUMBNAIL_RADIUS = 12;
const THUMBNAIL_LAYOUT = { width: THUMBNAIL, height: THUMBNAIL, overflow: "hidden" as const };
const WRAP_ROW = { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 };

function PostFileThumbnail(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly file: SwarmPostFile;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  // Minted while the row is on screen: the file is read live from its author's workspace.
  const url = useAssetUrl(props.environmentId, {
    _tag: "media-file",
    threadId: props.threadId,
    path: props.file.path,
  });
  const style = { background: theme.subtle, cornerRadius: THUMBNAIL_RADIUS };
  return (
    <Pressable onPress={props.onPress} layout={THUMBNAIL_LAYOUT} style={style}>
      {url === null ? null : (
        <Image
          image={imageLoaderFor(url)}
          resizeMode="cover"
          layout={THUMBNAIL_LAYOUT}
          style={style}
        />
      )}
    </Pressable>
  );
}

/**
 * A post's workspace files: live references, opened in the file screen through their author's
 * thread. Without that thread (the agent is gone, or an older server) a row names the file only.
 */
function SwarmPostFiles(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | undefined;
  readonly files: ReadonlyArray<SwarmPostFile>;
}) {
  const theme = useTheme();
  const m = useMessages();
  const locale = useFormattingLocale();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environmentId, threadId } = props;
  const images =
    threadId === undefined ? [] : props.files.filter((file) => swarmPostFileIsImage(file));
  const rows = props.files.filter((file) => !images.includes(file));
  const open = (file: SwarmPostFile) => {
    if (threadId !== undefined) {
      navigation.push("ThreadFile", { environmentId, threadId, path: file.path });
    }
  };
  return (
    <>
      {images.length === 0 || threadId === undefined ? null : (
        <View layout={WRAP_ROW}>
          {images.map((file) => (
            <PostFileThumbnail
              key={file.path}
              environmentId={environmentId}
              threadId={threadId}
              file={file}
              onPress={() => open(file)}
            />
          ))}
        </View>
      )}
      {rows.map((file) => (
        <Pressable
          key={file.path}
          disabled={threadId === undefined}
          onPress={() => open(file)}
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            minHeight: 40,
            paddingLeft: 12,
            paddingRight: 12,
          }}
          style={{ background: theme.groupedCard, cornerRadius: 12 }}
        >
          <Icon name={fileIconName(file.name)} size={18} color={theme.secondary} />
          <Text
            fontSize={14}
            color={theme.foreground}
            numberOfLines={1}
            layout={{ flex: 1, minWidth: 0 }}
          >
            {file.name}
          </Text>
          <Text fontSize={12} color={theme.muted} iosRenderer="label">
            {formatAttachmentSize(file.sizeBytes, m, locale)}
          </Text>
        </Pressable>
      ))}
    </>
  );
}

/** A post's uploads: stored copies that belong to no thread, opened in the attachment viewers. */
function SwarmPostUploads(props: {
  readonly environmentId: EnvironmentId;
  readonly uploads: ReadonlyArray<ChatAttachment>;
}) {
  const theme = useTheme();
  const views = useState(() => new Map<string, NativeView>())[0];
  const scope = { environmentId: props.environmentId };
  const images = props.uploads.filter(isImageAttachment);
  const files = props.uploads.filter((upload) => !images.includes(upload));
  return (
    <>
      {images.length === 0 ? null : (
        <View layout={WRAP_ROW}>
          {images.map((upload) => (
            <View key={upload.id} layout={THUMBNAIL_LAYOUT}>
              <AttachmentImage
                threadRef={scope}
                attachment={upload}
                gallery={images}
                views={views}
                size={{ width: THUMBNAIL, height: THUMBNAIL }}
                cornerRadius={THUMBNAIL_RADIUS}
                background={theme.subtle}
              />
            </View>
          ))}
        </View>
      )}
      {files.map((upload) => (
        <AttachmentFileCard
          key={upload.id}
          threadRef={scope}
          attachment={upload}
          maxWidth={FILE_CARD_WIDTH}
        />
      ))}
    </>
  );
}

function ReferenceChip(props: {
  readonly label: string;
  readonly icon?: string;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={props.onPress}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        alignSelf: "flex-start",
        maxWidth: "100%",
        gap: 6,
        minHeight: 30,
        paddingLeft: 10,
        paddingRight: 10,
      }}
      style={{ background: theme.groupedCard, cornerRadius: 15 }}
    >
      {props.icon === undefined ? null : (
        <Icon name={props.icon} size={14} color={theme.secondary} />
      )}
      <Text
        fontSize={13}
        color={theme.foreground}
        numberOfLines={1}
        layout={{ flexShrink: 1, minWidth: 0 }}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

/**
 * A cited post, `#12 ada: first line…`, or the bare number while the forum does not hold that
 * post. It reads the forum where it is drawn, so a forum row needs no input for what it cites.
 */
export function SwarmPostChip(props: {
  readonly environmentId: EnvironmentId;
  readonly swarmId: SwarmId;
  readonly number: number;
  readonly sessionId: string | null;
}) {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environmentId, swarmId, number } = props;
  const post = useAtomValue(swarmForum({ environmentId, input: { swarmId } }), (result) => {
    const forum = AsyncResult.getOrElse(result, () => null);
    return forum === null || forum === "deleted" ? undefined : swarmPostLookup(forum.posts, number);
  });
  return (
    <ReferenceChip
      icon="text.bubble"
      label={
        post === undefined
          ? `#${number}`
          : m(
              msg`#${{ number }} ${{ author: swarmPostAuthorName(post, isOwnSwarmPost(post, props.sessionId), m) }}: ${{ line: swarmPostExcerpt(post.body) }}`,
            )
      }
      onPress={() => navigation.push("SwarmPost", { environmentId, swarmId, number })}
    />
  );
}

// A post never changes, so what its body cites is scanned once.
const referencesByPost = new WeakMap<SwarmForumPost, SwarmPostReferences>();
function referencesOf(post: SwarmForumPost) {
  let references = referencesByPost.get(post);
  if (references === undefined) {
    references = swarmPostReferences(post.body, post.number);
    referencesByPost.set(post, references);
  }
  return references;
}

/** The chips of a post that cites something. A claim the board does not hold draws no chip. */
function ReferenceChips(props: {
  readonly environmentId: EnvironmentId;
  readonly swarmId: SwarmId;
  readonly references: SwarmPostReferences;
  readonly sessionId: string | null;
}) {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environmentId, swarmId, references } = props;
  // The empty board on a server without one, which hides every claim chip.
  const board = useAtomValue(swarmBoard({ environmentId, input: { swarmId } }), (result) =>
    AsyncResult.getOrElse(result, () => EMPTY_SWARM_BOARD),
  );
  const claims = references.claims.flatMap((number) => board.byNumber.get(number) ?? []);
  if (references.posts.length === 0 && claims.length === 0) return null;
  return (
    <View layout={{ gap: 6 }}>
      {references.posts.map((number) => (
        <SwarmPostChip
          key={`post:${number}`}
          environmentId={environmentId}
          swarmId={swarmId}
          number={number}
          sessionId={props.sessionId}
        />
      ))}
      {claims.map((claim) => (
        <ReferenceChip
          key={`claim:${claim.number}`}
          icon="checkmark.circle"
          label={m(
            msg`claim ${{ number: claim.number }} · ${{ column: swarmBoardColumnLabel(claim.column, m) }}: ${{ statement: claim.statement }}`,
          )}
          onPress={() =>
            navigation.push("SwarmClaim", { environmentId, swarmId, claim: claim.number })
          }
        />
      ))}
    </View>
  );
}

/** What a post shows under its header: the body, its workspace files, its uploads, what it cites. */
export function SwarmPostContent(props: {
  readonly environmentId: EnvironmentId;
  readonly swarmId: SwarmId;
  readonly post: SwarmForumPost;
  /** The agent that wrote the post, when the swarm still lists it. */
  readonly member: SwarmMember | undefined;
  readonly sessionId: string | null;
}) {
  const { environmentId, swarmId, post, member } = props;
  // A path opens only through its author's thread here, so the project root is never needed.
  const workspace = swarmAuthorWorkspace(
    post.authorHandle,
    { members: member === undefined ? [] : [member] },
    "",
  );
  const references = referencesOf(post);
  return (
    <>
      <SwarmMarkdown environmentId={environmentId} text={post.body} workspace={workspace} />
      {post.files === undefined || post.files.length === 0 ? null : (
        <SwarmPostFiles
          environmentId={environmentId}
          threadId={workspace.threadId}
          files={post.files}
        />
      )}
      {post.uploads === undefined || post.uploads.length === 0 ? null : (
        <SwarmPostUploads environmentId={environmentId} uploads={post.uploads} />
      )}
      {references.posts.length === 0 && references.claims.length === 0 ? null : (
        <ReferenceChips
          environmentId={environmentId}
          swarmId={swarmId}
          references={references}
          sessionId={props.sessionId}
        />
      )}
    </>
  );
}
