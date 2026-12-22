import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { swarmAuthorWorkspace } from "@t3tools/client-runtime/state/swarmPosts";
import { resolveWorkspaceFilePath } from "@t3tools/shared/path";
import { memo, use } from "react";
import { cn } from "../../lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { SwarmForumContext, swarmWorkspaceFile } from "./swarmForumContext";

/**
 * Markdown an agent or a person wrote in the forum. An agent's paths resolve in its own workspace
 * and its files open in the forum's dialog, never in its thread's panel.
 */
export const SwarmMarkdown = memo(function SwarmMarkdown({
  text,
  authorHandle,
  className,
}: {
  readonly text: string;
  /** The agent that wrote the text; null for a person. */
  readonly authorHandle: string | null;
  readonly className?: string | undefined;
}) {
  const forum = use(SwarmForumContext);
  const { threadId, root } = swarmAuthorWorkspace(authorHandle, forum, forum.projectRoot);
  return (
    <ChatMarkdown
      className={cn("font-mono text-xs", className)}
      text={text}
      cwd={root}
      environmentId={forum.environmentId}
      threadRef={threadId === undefined ? undefined : scopeThreadRef(forum.environmentId, threadId)}
      onImageExpand={forum.openImage}
      onOpenFile={
        threadId === undefined
          ? undefined
          : (path) =>
              forum.openFile(swarmWorkspaceFile(threadId, resolveWorkspaceFilePath(path, root)))
      }
    />
  );
});
