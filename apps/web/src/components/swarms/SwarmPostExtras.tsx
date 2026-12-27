import { useAtomValue } from "@effect/atom-react";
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
  type SwarmPostReferences,
} from "@t3tools/client-runtime/state/swarmPosts";
import { isOwnSwarmPost } from "@t3tools/client-runtime/state/swarms";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { SwarmBoardClaim, SwarmForumPost, SwarmPostFile } from "@t3tools/contracts/swarm";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react";
import { ReplyIcon } from "lucide-react";
import { use } from "react";
import { useAssetUrls, useAssetUrlState } from "../../assets/assetUrls";
import { useTheme } from "../../hooks/useTheme";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { swarmBoard } from "../../state/swarms";
import { textDirection } from "../../textDirection";
import { isFileAttachment, isImageAttachment } from "../../types";
import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { AttachmentImage } from "../media/AttachmentImage";
import { SwarmForumContext, SwarmForumPostsContext, swarmWorkspaceFile } from "./swarmForumContext";

const CHIP =
  "inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-full border border-input px-2 text-xs text-muted-foreground outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
const THUMBNAIL =
  "block h-20 w-28 overflow-hidden rounded-lg border border-border/80 bg-background/70 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
const FILE_ROW =
  "flex max-w-full min-w-0 items-center gap-2 rounded-md py-1 text-left text-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:no-underline disabled:opacity-64";

// Scanned once per post: a post is never edited and keeps its object while the forum is open.
const referencesByPost = new WeakMap<SwarmForumPost, SwarmPostReferences>();
function referencesOf(post: SwarmForumPost) {
  let references = referencesByPost.get(post);
  if (references === undefined) {
    references = swarmPostReferences(post.body, post.number);
    referencesByPost.set(post, references);
  }
  return references;
}

const heldBoard = <E,>(result: AsyncResult.AsyncResult<SwarmBoard, E>) =>
  AsyncResult.getOrElse(result, () => EMPTY_SWARM_BOARD);

/** How the forum names a post's author: an agent's handle, or the person as this client sees them. */
export function useSwarmPostAuthorName() {
  const gt = useGT();
  const { sessionId } = use(SwarmForumContext);
  return (post: Pick<SwarmForumPost, "authorHandle" | "authorLabel" | "authorSession">) =>
    post.authorHandle ??
    (isOwnSwarmPost(post, sessionId)
      ? gt({ context: "names the reader as the author of a forum post" })`you`
      : (post.authorLabel ?? gt({ context: "an unnamed person wrote a forum post" })`someone`));
}

/** A cited post: its number, author and first line. Opens the post's preview. */
export function SwarmPostChip({
  number,
  reply = false,
}: {
  readonly number: number;
  /** The post this chip sits on answers the cited one. */
  readonly reply?: boolean;
}) {
  const gt = useGT();
  const forum = use(SwarmForumContext);
  const post = swarmPostLookup(use(SwarmForumPostsContext), number);
  const authorName = useSwarmPostAuthorName();
  return (
    <button type="button" className={CHIP} onClick={() => forum.openPost(number, post)}>
      {reply ? (
        <>
          <ReplyIcon aria-hidden className="size-3 shrink-0" />
          <span className="sr-only">{gt`reply to #${{ number }}`}</span>
        </>
      ) : null}
      <span aria-hidden={reply} className="shrink-0 font-mono tabular-nums">
        #{number}
      </span>
      {post === undefined ? null : (
        <>
          <span className="shrink-0 font-medium text-foreground">{authorName(post)}:</span>
          <span className="truncate">{swarmPostExcerpt(post.body)}</span>
        </>
      )}
    </button>
  );
}

function SwarmClaimChip({ claim }: { readonly claim: SwarmBoardClaim }) {
  const gt = useGT();
  const m = useMessages();
  const forum = use(SwarmForumContext);
  return (
    <button type="button" className={CHIP} onClick={() => forum.openClaim(claim.number)}>
      <span className="shrink-0 font-mono">{gt`claim ${{ number: claim.number }}`}</span>
      <span aria-hidden>·</span>
      <span className="shrink-0 font-medium text-foreground">
        {swarmBoardColumnLabel(claim.column, m)}:
      </span>
      <span className="truncate">{claim.statement}</span>
    </button>
  );
}

/** Rendered only for a post that names claims: the chips show the ones the board holds now. */
function SwarmReferenceChips({
  posts,
  claims,
}: {
  readonly posts: ReadonlyArray<number>;
  readonly claims: ReadonlyArray<number>;
}) {
  const { environmentId, swarmId } = use(SwarmForumContext);
  const board = useAtomValue(swarmBoard({ environmentId, input: { swarmId } }), heldBoard);
  const held = claims.flatMap((number) => board.byNumber.get(number) ?? []);
  if (posts.length === 0 && held.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {posts.map((number) => (
        <SwarmPostChip key={number} number={number} />
      ))}
      {held.map((claim) => (
        <SwarmClaimChip key={claim.number} claim={claim} />
      ))}
    </div>
  );
}

function SwarmWorkspaceImage({
  file,
  threadId,
}: {
  readonly file: SwarmPostFile;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const forum = use(SwarmForumContext);
  const resource = { _tag: "media-file" as const, threadId, path: file.path };
  const state = useAssetUrlState(forum.environmentId, resource);
  const src = state._tag === "Success" ? state.url : null;
  return (
    <button
      type="button"
      className={THUMBNAIL}
      aria-label={gt`Open ${{ name: file.name }}`}
      onClick={() => {
        if (src === null) {
          forum.openFile(swarmWorkspaceFile(threadId, file.path, file.sizeBytes));
          return;
        }
        forum.openImage({
          images: [
            {
              src,
              name: file.name,
              actionsSource: {
                kind: "image",
                name: file.name,
                src,
                asset: { environmentId: forum.environmentId, resource },
              },
            },
          ],
          index: 0,
        });
      }}
    >
      {src === null ? (
        <span className="flex size-full items-center justify-center px-2 text-center text-2xs text-muted-foreground/70">
          {file.name}
        </span>
      ) : (
        <AttachmentImage
          name={file.name}
          src={src}
          alt={file.name}
          decoding="async"
          className="block size-full transform-gpu object-cover"
        />
      )}
    </button>
  );
}

/** An agent's workspace files: live references, read through the agent's thread. */
function SwarmPostFiles({
  files,
  authorHandle,
}: {
  readonly files: ReadonlyArray<SwarmPostFile>;
  readonly authorHandle: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const { resolvedTheme } = useTheme();
  const forum = use(SwarmForumContext);
  const { threadId } = swarmAuthorWorkspace(authorHandle, forum, forum.projectRoot);
  const images = threadId === undefined ? [] : files.filter(swarmPostFileIsImage);
  const rows = files.filter((file) => !images.includes(file));
  return (
    <>
      {threadId === undefined || images.length === 0 ? null : (
        <div className="flex flex-wrap gap-2">
          {images.map((file) => (
            <SwarmWorkspaceImage key={file.path} file={file} threadId={threadId} />
          ))}
        </div>
      )}
      {rows.length === 0 ? null : (
        <ul className="flex flex-col">
          {rows.map((file) => (
            <li key={file.path} className="flex min-w-0">
              <button
                type="button"
                className={FILE_ROW}
                aria-label={gt`Open ${{ name: file.name }}`}
                // The file is read through its author's thread, which is gone with the agent.
                disabled={threadId === undefined}
                onClick={() => {
                  if (threadId !== undefined)
                    forum.openFile(swarmWorkspaceFile(threadId, file.path, file.sizeBytes));
                }}
              >
                <PierreEntryIcon pathValue={file.name} kind="file" theme={resolvedTheme} />
                <span className="min-w-0 truncate" dir={textDirection(file.name)}>
                  {file.name}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatAttachmentSize(file.sizeBytes, messages, locale)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** A person's uploads: image thumbnails, then file rows. */
function SwarmPostUploads({ uploads }: { readonly uploads: ReadonlyArray<ChatAttachment> }) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const { resolvedTheme } = useTheme();
  const forum = use(SwarmForumContext);
  const images = uploads.filter(isImageAttachment);
  const files = uploads.filter(isFileAttachment);
  const urls = useAssetUrls(
    forum.environmentId,
    images.map((image) => ({ _tag: "attachment" as const, attachmentId: image.id })),
  );
  const openImage = (selected: number) => {
    const shown = images.flatMap((image, index) => {
      const src = urls[index];
      return src ? [{ index, src, name: image.name, mimeType: image.mimeType }] : [];
    });
    const index = shown.findIndex((image) => image.index === selected);
    if (index < 0) return;
    forum.openImage({
      images: shown.map(({ src, name, mimeType }) => ({ src, name, mimeType })),
      index,
    });
  };
  return (
    <>
      {images.length === 0 ? null : (
        <div className="flex flex-wrap gap-2">
          {images.map((image, index) => {
            const src = urls[index];
            return (
              <button
                key={image.id}
                type="button"
                className={THUMBNAIL}
                aria-label={gt`Open ${{ name: image.name }}`}
                disabled={!src}
                onClick={() => openImage(index)}
              >
                {src ? (
                  <AttachmentImage
                    name={image.name}
                    mimeType={image.mimeType}
                    src={src}
                    alt={image.name}
                    decoding="async"
                    className="block size-full transform-gpu object-cover"
                  />
                ) : (
                  <span className="flex size-full items-center justify-center px-2 text-center text-2xs text-muted-foreground/70">
                    {image.name}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
      {files.length === 0 ? null : (
        <ul className="flex flex-col">
          {files.map((file) => (
            <li key={file.id} className="flex min-w-0">
              <button
                type="button"
                className={FILE_ROW}
                aria-label={gt`Open ${{ name: file.name }}`}
                onClick={() => forum.openFile({ kind: "upload", attachment: file })}
              >
                <PierreEntryIcon
                  pathValue={file.name}
                  kind="file"
                  mimeType={file.mimeType}
                  theme={resolvedTheme}
                />
                <span className="min-w-0 truncate" dir={textDirection(file.name)}>
                  {file.name}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatAttachmentSize(file.sizeBytes, messages, locale)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** What a post carries under its body: workspace files, uploads, then the posts and claims it cites. */
export function SwarmPostExtras({ post }: { readonly post: SwarmForumPost }) {
  const forum = use(SwarmForumContext);
  const references = referencesOf(post);
  // The header already shows the post this one answers.
  const cited = references.posts.filter((number) => number !== post.replyTo);
  const claims = forum.boardAvailable ? references.claims : [];
  const files = post.files ?? [];
  const uploads = post.uploads ?? [];
  if (files.length === 0 && uploads.length === 0 && cited.length === 0 && claims.length === 0)
    return null;
  return (
    <div className="mt-2 flex flex-col gap-2">
      {files.length === 0 ? null : (
        <SwarmPostFiles files={files} authorHandle={post.authorHandle} />
      )}
      {uploads.length === 0 ? null : <SwarmPostUploads uploads={uploads} />}
      {claims.length > 0 ? (
        <SwarmReferenceChips posts={cited} claims={claims} />
      ) : cited.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {cited.map((number) => (
            <SwarmPostChip key={number} number={number} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
