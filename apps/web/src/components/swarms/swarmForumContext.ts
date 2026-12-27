import type { AssetResource } from "@t3tools/contracts/assets";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { SwarmForumPost, SwarmId, SwarmMember } from "@t3tools/contracts/swarm";
import { hostPreviewMimeTypeFromExtension } from "@t3tools/shared/filePreview";
import { createContext } from "react";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";

/** A file the forum shows in its own dialog: a person's upload, or a file in an agent's workspace. */
export type SwarmFileTarget =
  | { readonly kind: "upload"; readonly attachment: ChatAttachment }
  | {
      readonly kind: "workspace";
      readonly name: string;
      readonly sizeBytes: number;
      readonly resource: Extract<AssetResource, { _tag: "media-file" }>;
    };

/** `path` is absolute and read through the thread of the agent whose workspace holds it. */
export function swarmWorkspaceFile(threadId: ThreadId, path: string, sizeBytes = 0) {
  const name = path.split(/[\\/]/).at(-1) || path;
  const extension = /\.[^./\\]+$/.exec(name)?.[0] ?? "";
  return {
    kind: "workspace",
    name,
    sizeBytes,
    resource: {
      _tag: "media-file",
      threadId,
      path,
      // The server serves only previewable types as they are. Any other type (a log, source) is
      // read as bytes by the viewer, which is how the workspace file panel reads them too.
      ...(hostPreviewMimeTypeFromExtension(extension) === null
        ? { disposition: "attachment" as const }
        : {}),
    },
  } satisfies SwarmFileTarget;
}

export interface SwarmForumContextValue {
  readonly environmentId: EnvironmentId;
  readonly swarmId: SwarmId;
  readonly members: ReadonlyArray<SwarmMember>;
  readonly projectRoot: string;
  readonly sessionId: string | null;
  /** The server keeps uploads on posts and serves the evidence board. */
  readonly boardAvailable: boolean;
  readonly openFile: (target: SwarmFileTarget) => void;
  readonly openImage: (preview: ExpandedImagePreview) => void;
  /** `loaded` is the post when the page holds it; an older one is fetched. */
  readonly openPost: (number: number, loaded: SwarmForumPost | undefined) => void;
  readonly openClaim: (number: number) => void;
}

/** What a forum row, a post preview and an evidence item need of the page. Set by `SwarmView`. */
export const SwarmForumContext = createContext<SwarmForumContextValue>(null!);

/** The loaded posts, apart from the rest so that only post chips re-render when one arrives. */
export const SwarmForumPostsContext = createContext<ReadonlyArray<SwarmForumPost>>([]);
