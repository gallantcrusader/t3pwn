import type { SwarmAuthorWorkspace } from "@t3tools/client-runtime/state/swarmPosts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveWorkspaceFilePath } from "@t3tools/shared/path";
import { useCallback } from "react";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";

import { openUrl } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { Markdown } from "../markdown/Markdown.tsx";
import { messageLinkTarget } from "../thread/messageLinks.ts";

const WEB_URL = /^https?:\/\//i;

/**
 * A forum post's or an evidence item's Markdown. A file link opens through its author's thread,
 * against that agent's root; with no thread there is no file screen to open, so it stays text.
 * Not MessageMarkdown: that follows the thread's checkpoints, skills and workspace, which would
 * stream every author's thread to a phone that is only reading the forum.
 */
export function SwarmMarkdown(props: {
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly workspace: SwarmAuthorWorkspace;
}) {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environmentId } = props;
  const { threadId, root } = props.workspace;
  // The native text view rebinds its listener when this changes, so it keeps one identity.
  const onLinkPress = useCallback(
    (href: string) => {
      const target = messageLinkTarget(href, true);
      if (target.kind === "file") {
        if (threadId === undefined) return;
        navigation.push("ThreadFile", {
          environmentId,
          threadId,
          path: resolveWorkspaceFilePath(target.path, root),
          ...(target.line === undefined ? {} : { line: target.line }),
        });
        return;
      }
      if (target.kind === "web" || target.kind === "external") openUrl(target.url);
      else if (WEB_URL.test(href)) openUrl(href);
    },
    [environmentId, navigation, root, threadId],
  );
  return <Markdown text={props.text} onLinkPress={onLinkPress} />;
}
