import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import {
  EMPTY_SWARM_BOARD,
  swarmBoardColumnLabel,
  type SwarmBoard,
} from "@t3tools/client-runtime/state/swarmBoard";
import {
  swarmAuthorWorkspace,
  swarmPostExcerpt,
  swarmPostFileIsImage,
  swarmPostLookup,
  swarmPostReferences,
  type SwarmAuthorWorkspace,
} from "@t3tools/client-runtime/state/swarmPosts";
import { isOwnSwarmPost } from "@t3tools/client-runtime/state/swarms";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Swarm, SwarmForumPost, SwarmId, SwarmPostFile } from "@t3tools/contracts/swarm";
import { imageMimeType } from "@t3tools/shared/image";
import { Image } from "expo-image";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { PierreEntryIcon } from "../../components/PierreEntryIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { assetImageSource } from "../../lib/assetImageSource";
import { remoteAttachmentImageSource } from "../../lib/filePreviewGallery";
import { useAssetUrl } from "../../state/assets";
import { useProject } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentSessionId } from "../../state/session";
import { swarmBoard, swarmForum } from "../../state/swarms";
import { SwarmMarkdown, useSwarmFileOpen, useSwarmMedia, useSwarmOpen } from "./SwarmMarkdown";

/**
 * What a screen opened from a swarm reads of it: the swarm and its loaded posts, its board, and
 * where a person's paths resolve. These are the forum screen's own subscriptions, already open.
 */
export function useSwarmScene(environmentId: EnvironmentId, swarmId: SwarmId) {
  const forum = useEnvironmentQuery(swarmForum({ environmentId, input: { swarmId } }));
  const board = useEnvironmentQuery(swarmBoard({ environmentId, input: { swarmId } }));
  const sessionId = useEnvironmentSessionId(environmentId);
  const held = forum.data === "deleted" ? null : forum.data;
  const project = useProject(
    held === null ? null : scopeProjectRef(environmentId, held.swarm.projectId),
  );
  return {
    /** Null while the forum loads, when it failed (`forumError`) and once the swarm is `deleted`. */
    forum: held,
    forumError: forum.error,
    deleted: forum.data === "deleted",
    board: board.data ?? EMPTY_SWARM_BOARD,
    projectRoot: project?.workspaceRoot ?? "",
    sessionId,
  };
}

/** How a post names its author: an agent's handle, or the person as the forum names one. */
export function useSwarmAuthorName() {
  const gt = useGT();
  return (
    post: Pick<SwarmForumPost, "authorHandle" | "authorLabel" | "authorSession">,
    sessionId: string | null,
  ) =>
    post.authorHandle ??
    (isOwnSwarmPost(post, sessionId)
      ? gt({ context: "names the reader as the author of a forum post" })`you`
      : (post.authorLabel ?? gt({ context: "an unnamed person wrote a forum post" })`someone`));
}

const THUMBNAIL_SIZE = 72;

function Thumbnail(props: {
  readonly environmentId: EnvironmentId;
  readonly resource: AssetResource;
  readonly name: string;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const url = useAssetUrl(props.environmentId, props.resource);
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={gt`Open ${{ name: props.name }}`}
      className="overflow-hidden rounded-xl bg-subtle active:opacity-70"
      style={{ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE }}
      onPress={props.onPress}
    >
      {url === null ? null : (
        <Image
          source={assetImageSource(props.environmentId, props.resource, url)}
          cachePolicy="memory-disk"
          contentFit="cover"
          style={{ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE }}
        />
      )}
    </Pressable>
  );
}

function FileRow(props: {
  readonly name: string;
  readonly sizeBytes: number;
  /** Null when the file has nowhere to open from. */
  readonly onPress: (() => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const size = formatAttachmentSize(props.sizeBytes, m, locale);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Open ${{ name: props.name }}`}
      accessibilityValue={{ text: size }}
      disabled={props.onPress === null}
      className="flex-row items-center gap-2 rounded-xl bg-subtle px-3 py-2 active:opacity-70"
      onPress={() => props.onPress?.()}
    >
      <PierreEntryIcon path={props.name} kind="file" size={18} />
      <Text className="min-w-0 flex-1 text-sm text-foreground" numberOfLines={1}>
        {props.name}
      </Text>
      <Text className="text-xs text-foreground-muted">{size}</Text>
    </Pressable>
  );
}

/** A post's workspace files: live references, opened through the author's workspace. */
function PostFiles(props: {
  readonly environmentId: EnvironmentId;
  readonly files: ReadonlyArray<SwarmPostFile>;
  readonly workspace: SwarmAuthorWorkspace;
  readonly presented?: boolean | undefined;
}) {
  const media = useSwarmMedia();
  const openFile = useSwarmFileOpen(props);
  const { environmentId, workspace } = props;
  const { threadId, root } = workspace;
  const resource = (path: string): AssetResource | null =>
    threadId !== undefined
      ? { _tag: "media-file", threadId, path }
      : root === ""
        ? null
        : { _tag: "draft-workspace-file", cwd: root, path };
  const reachable = threadId !== undefined || root !== "";
  const images = props.files.flatMap((file) => {
    const source = swarmPostFileIsImage(file) ? resource(file.path) : null;
    return source === null ? [] : [{ file, resource: source }];
  });
  const rows = props.files.filter((file) => !images.some((image) => image.file === file));
  return (
    <>
      {images.length === 0 ? null : (
        <View className="flex-row flex-wrap gap-2">
          {images.map((image) => (
            <Thumbnail
              key={image.file.path}
              environmentId={environmentId}
              resource={image.resource}
              name={image.file.name}
              onPress={() =>
                media.openFile({
                  kind: "image",
                  name: image.file.name,
                  environmentId,
                  resource: image.resource,
                })
              }
            />
          ))}
        </View>
      )}
      {rows.map((file) => (
        <FileRow
          key={file.path}
          name={file.name}
          sizeBytes={file.sizeBytes}
          onPress={reachable ? () => openFile(file.path) : null}
        />
      ))}
    </>
  );
}

/** A post's uploads: stored copies, opened in the attachment viewers. They belong to no thread. */
function PostUploads(props: {
  readonly environmentId: EnvironmentId;
  readonly uploads: ReadonlyArray<ChatAttachment>;
  readonly presented?: boolean | undefined;
}) {
  const media = useSwarmMedia();
  const open = useSwarmOpen(props.presented);
  const { environmentId } = props;
  const images = props.uploads.filter(
    (upload) => upload.type === "image" || imageMimeType(upload) !== null,
  );
  const rows = props.uploads.filter((upload) => !images.includes(upload));
  return (
    <>
      {images.length === 0 ? null : (
        <View className="flex-row flex-wrap gap-2">
          {images.map((upload) => {
            const source = remoteAttachmentImageSource(environmentId, upload.id, upload);
            return (
              <Thumbnail
                key={upload.id}
                environmentId={environmentId}
                resource={source.resource}
                name={upload.name}
                onPress={() => media.openFile(source)}
              />
            );
          })}
        </View>
      )}
      {rows.map((upload) => (
        <FileRow
          key={upload.id}
          name={upload.name}
          sizeBytes={upload.sizeBytes}
          onPress={() =>
            open("NewTaskAttachment", {
              environmentId: String(environmentId),
              attachmentId: upload.id,
              name: upload.name,
              mimeType: upload.mimeType,
              sizeBytes: String(upload.sizeBytes),
            })
          }
        />
      ))}
    </>
  );
}

/** A cited post: `#12 ada: first line…`, or the bare number when the post is not loaded. */
export function SwarmPostChip(props: {
  readonly environmentId: EnvironmentId;
  readonly swarmId: SwarmId;
  readonly number: number;
  /** The loaded posts, searched for the cited one. */
  readonly posts: ReadonlyArray<SwarmForumPost>;
  readonly sessionId: string | null;
  readonly presented?: boolean | undefined;
}) {
  const gt = useGT();
  const authorName = useSwarmAuthorName();
  const open = useSwarmOpen(props.presented);
  const { number } = props;
  const post = swarmPostLookup(props.posts, number);
  const label =
    post === undefined
      ? `#${number}`
      : gt`#${{ number }} ${{ author: authorName(post, props.sessionId) }}: ${{ line: swarmPostExcerpt(post.body) }}`;
  return (
    <Chip
      label={label}
      onPress={() =>
        open("SwarmPost", {
          environmentId: String(props.environmentId),
          swarmId: String(props.swarmId),
          number,
        })
      }
    />
  );
}

/** The posts and board claims a post cites. A claim the board does not hold draws no chip. */
function PostReferences(props: {
  readonly environmentId: EnvironmentId;
  readonly swarmId: SwarmId;
  readonly post: SwarmForumPost;
  readonly posts: ReadonlyArray<SwarmForumPost>;
  readonly board: SwarmBoard;
  readonly sessionId: string | null;
  readonly presented?: boolean | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const open = useSwarmOpen(props.presented);
  const { environmentId, swarmId, post, board } = props;
  const references = swarmPostReferences(post.body, post.number);
  const claims = references.claims.flatMap((number) => board.byNumber.get(number) ?? []);
  if (references.posts.length === 0 && claims.length === 0) return null;
  return (
    <View className="flex-row flex-wrap gap-2">
      {references.posts.map((number) => (
        <SwarmPostChip
          key={number}
          environmentId={environmentId}
          swarmId={swarmId}
          number={number}
          posts={props.posts}
          sessionId={props.sessionId}
          presented={props.presented}
        />
      ))}
      {claims.map((claim) => (
        <Chip
          key={claim.number}
          icon="checkmark.circle"
          label={gt`claim ${{ number: claim.number }} · ${{ column: swarmBoardColumnLabel(claim.column, m) }}: ${{ statement: claim.statement }}`}
          onPress={() =>
            open("SwarmClaim", {
              environmentId: String(environmentId),
              swarmId: String(swarmId),
              claim: claim.number,
            })
          }
        />
      ))}
    </View>
  );
}

/** What a post shows under its header: body, workspace files, uploads, then what it cites. */
export function SwarmPostContent(props: {
  readonly environmentId: EnvironmentId;
  readonly swarm: Pick<Swarm, "id" | "members">;
  readonly post: SwarmForumPost;
  /** The loaded posts, so a cited one shows its author and first line. */
  readonly posts: ReadonlyArray<SwarmForumPost>;
  /** The empty board on a server without one, which hides every claim chip. */
  readonly board: SwarmBoard;
  /** Empty until the project is known: the author's relative paths stay text until then. */
  readonly projectRoot: string;
  readonly sessionId: string | null;
  /** The post is shown in a sheet. */
  readonly presented?: boolean | undefined;
}) {
  const { environmentId, swarm, post, presented } = props;
  const workspace = swarmAuthorWorkspace(post.authorHandle, swarm, props.projectRoot);
  return (
    <>
      <SwarmMarkdown
        environmentId={environmentId}
        markdown={post.body}
        workspace={workspace}
        presented={presented}
      />
      {post.files === undefined || post.files.length === 0 ? null : (
        <PostFiles
          environmentId={environmentId}
          files={post.files}
          workspace={workspace}
          presented={presented}
        />
      )}
      {post.uploads === undefined || post.uploads.length === 0 ? null : (
        <PostUploads environmentId={environmentId} uploads={post.uploads} presented={presented} />
      )}
      <PostReferences
        environmentId={environmentId}
        swarmId={swarm.id}
        post={post}
        posts={props.posts}
        board={props.board}
        sessionId={props.sessionId}
        presented={presented}
      />
    </>
  );
}
