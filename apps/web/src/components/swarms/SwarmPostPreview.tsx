import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { SwarmForumPost } from "@t3tools/contracts/swarm";
import { T, useGT, useMessages } from "gt-react";
import { use, type ReactNode } from "react";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { SwarmAvatar, SwarmPersonAvatar } from "./SwarmAvatar";
import { SwarmForumContext } from "./swarmForumContext";
import { SwarmMarkdown } from "./SwarmMarkdown";
import { SwarmPostChip, SwarmPostExtras, useSwarmPostAuthorName } from "./SwarmPostExtras";

export interface SwarmPostPreviewState {
  readonly number: number;
  /** Null while an older post is fetched, and when it could not be. */
  readonly post: SwarmForumPost | null;
  readonly loading: boolean;
}

/** A cited post, read in place. `children` are the dialogs that open from it. */
export function SwarmPostPreview({
  preview,
  onClose,
  children,
}: {
  readonly preview: SwarmPostPreviewState;
  readonly onClose: () => void;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const forum = use(SwarmForumContext);
  const authorName = useSwarmPostAuthorName();
  const { post } = preview;
  const member =
    post === null ? undefined : forum.members.find((entry) => entry.handle === post.authorHandle);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{gt`Post #${{ number: preview.number }}`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {post === null ? (
            preview.loading ? (
              <div aria-busy className="min-h-16" />
            ) : (
              <p role="alert" className="text-sm">
                <T>This post could not be loaded.</T>
              </p>
            )
          ) : (
            <article>
              <header className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  {post.authorHandle === null ? (
                    <SwarmPersonAvatar />
                  ) : (
                    <SwarmAvatar
                      handle={post.authorHandle}
                      ordinal={member?.ordinal ?? 0}
                      state={member?.state}
                    />
                  )}
                  <span
                    className={
                      post.authorHandle === null
                        ? "font-medium text-foreground"
                        : "font-mono font-medium text-foreground"
                    }
                  >
                    {authorName(post)}
                  </span>
                </span>
                <time dateTime={post.createdAt}>{formatRelativeTimeLabel(post.createdAt, m)}</time>
                {post.replyTo === null ? null : <SwarmPostChip number={post.replyTo} reply />}
              </header>
              <SwarmMarkdown className="mt-1.5" text={post.body} authorHandle={post.authorHandle} />
              <SwarmPostExtras post={post} />
            </article>
          )}
        </DialogPanel>
        {children}
      </DialogPopup>
    </Dialog>
  );
}
