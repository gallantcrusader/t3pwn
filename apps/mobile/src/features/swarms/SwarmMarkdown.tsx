import { StackActions, useNavigation } from "@react-navigation/native";
import type { SwarmAuthorWorkspace } from "@t3tools/client-runtime/state/swarmPosts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createContext, use, useState, type ReactNode } from "react";

import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { VideoPreviewModal, type VideoPreviewSource } from "../../components/ui/VideoPreviewModal";
import { resolveMarkdownLinkPresentation } from "../../lib/markdownLinks";
import { resolveMarkdownMediaPreview } from "../../lib/markdownMedia";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useMarkdownImageSource } from "../../native/useMarkdownImageSource";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { fileRoutePathSegments, resolveMarkdownFileLinkPath } from "../files/filePath";

interface SwarmMedia {
  readonly openFile: (source: FilePreviewSource) => void;
  readonly openVideo: (source: VideoPreviewSource) => void;
}

const SwarmMediaContext = createContext<SwarmMedia>({ openFile: () => {}, openVideo: () => {} });

/** The image and video viewers of one swarm screen: its posts and evidence share them. */
export function SwarmMediaHost(props: { readonly children: ReactNode }) {
  const [file, setFile] = useState<FilePreviewSource | null>(null);
  const [video, setVideo] = useState<VideoPreviewSource | null>(null);
  return (
    <SwarmMediaContext value={{ openFile: setFile, openVideo: setVideo }}>
      {props.children}
      <FilePreviewModal source={file} onRequestClose={() => setFile(null)} />
      <VideoPreviewModal source={video} onRequestClose={() => setVideo(null)} />
    </SwarmMediaContext>
  );
}

export const useSwarmMedia = () => use(SwarmMediaContext);

/**
 * Opens a route from a swarm screen. `presented` is a sheet: a page pushed under a sheet stays
 * hidden behind it, so the page takes the sheet's place.
 */
export function useSwarmOpen(presented: boolean | undefined) {
  const navigation = useNavigation();
  return (name: string, params: object) =>
    navigation.dispatch(
      presented ? StackActions.replace(name, params) : StackActions.push(name, params),
    );
}

/**
 * Opens a file of an author's workspace in the file viewer: through the author's thread, or
 * against the project root when the author has none (a person, a member whose thread is gone).
 */
export function useSwarmFileOpen(input: {
  readonly environmentId: EnvironmentId;
  readonly workspace: SwarmAuthorWorkspace;
  readonly presented?: boolean | undefined;
}) {
  const open = useSwarmOpen(input.presented);
  const { environmentId, workspace } = input;
  return (path: string, line?: number) => {
    const params = {
      environmentId: String(environmentId),
      path: fileRoutePathSegments(path),
      ...(line === undefined ? {} : { line: String(line) }),
    };
    if (workspace.threadId === undefined) open("NewTaskFile", { ...params, cwd: workspace.root });
    else open("ThreadFile", { ...params, threadId: String(workspace.threadId) });
  };
}

/**
 * Markdown an agent or a person wrote in a swarm, with its links and images resolved against the
 * author's workspace. It reads nothing of the author's thread until a file is opened.
 */
export function SwarmMarkdown(props: {
  readonly environmentId: EnvironmentId;
  readonly markdown: string;
  /** Where the author's paths resolve: `swarmAuthorWorkspace`. An empty root resolves none. */
  readonly workspace: SwarmAuthorWorkspace;
  readonly presented?: boolean | undefined;
}) {
  const { environmentId, workspace } = props;
  const styles = useMarkdownPreviewStyles();
  const media = useSwarmMedia();
  const openFile = useSwarmFileOpen(props);
  const workspaceRoot = workspace.root === "" ? null : workspace.root;
  const resolveImageSource = useMarkdownImageSource({
    environmentId,
    threadId: workspace.threadId ?? null,
    workspaceRoot,
  });
  const openHref = (href: string, imageEmbed: boolean) => {
    const preview = resolveMarkdownMediaPreview(href, {
      environmentId,
      threadId: workspace.threadId,
      workspaceRoot,
      imageEmbed,
    });
    if (preview === null || preview.kind === "file") {
      const link = resolveMarkdownLinkPresentation(href);
      if (link.kind !== "file" || workspaceRoot === null) return false;
      const target = resolveMarkdownFileLinkPath(
        workspaceRoot,
        workspaceRoot,
        link.path,
        appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.homeDirectory,
      );
      if (target === null) return false;
      openFile(target, link.line);
      return true;
    }
    if (preview.kind === "video") media.openVideo(preview.source);
    else media.openFile(preview.source);
    return true;
  };
  return (
    <SelectableMarkdownText
      markdown={props.markdown}
      textStyle={styles.nativeTextStyle}
      onLinkPress={(href) => {
        if (!openHref(href, false)) void tryOpenWebLink(href, "markdown-link");
      }}
      resolveImageSource={resolveImageSource}
      onImagePress={(href) => {
        openHref(href, true);
      }}
    />
  );
}
