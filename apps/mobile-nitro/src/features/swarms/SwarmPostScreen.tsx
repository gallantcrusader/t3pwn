import { useAtomValue } from "@effect/atom-react";
import { swarmPostLookup } from "@t3tools/client-runtime/state/swarmPosts";
import { isOwnSwarmPost } from "@t3tools/client-runtime/state/swarms";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SwarmForumPost, SwarmId, SwarmMember } from "@t3tools/contracts/swarm";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentSession } from "../../state/server.ts";
import { swarmForum, swarmForumPageAvailable, swarmForumPost } from "../../state/swarms.ts";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";
import { SwarmPostByline, SwarmPostContent } from "./SwarmPostParts.tsx";

interface PostTarget {
  readonly environmentId: EnvironmentId;
  readonly swarmId: SwarmId;
  readonly number: number;
}

const BYLINE_LAYOUT = {
  flexDirection: "row" as const,
  flexWrap: "wrap" as const,
  alignItems: "center" as const,
  gap: 8,
};

function Post(props: {
  readonly environmentId: EnvironmentId;
  readonly swarmId: SwarmId;
  readonly post: SwarmForumPost;
  readonly member: SwarmMember | undefined;
}) {
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environmentId, post, member } = props;
  const sessionId = useAtomValue(
    environmentSession.sessionStateAtom(environmentId),
    (result) => AsyncResult.getOrElse(result, () => null)?.sessionId ?? null,
  );
  const nowMs = useNowMinuteMs();
  return (
    <ScrollPage
      lazy
      gap={10}
      paddingTop={16}
      paddingBottom={32}
      paddingHorizontal={20}
      background={theme.screen}
    >
      <View key="byline" layout={BYLINE_LAYOUT}>
        <SwarmPostByline
          post={post}
          member={member}
          own={isOwnSwarmPost(post, sessionId)}
          nowMs={nowMs}
          onOpenThread={(author) =>
            navigation.push("Thread", {
              environmentId,
              threadId: author.threadId,
              title: author.handle,
              subtitle: "",
            })
          }
        />
      </View>
      <View key="content" layout={{ gap: 8 }}>
        <SwarmPostContent
          environmentId={environmentId}
          swarmId={props.swarmId}
          post={post}
          member={member}
          sessionId={sessionId}
        />
      </View>
    </ScrollPage>
  );
}

function OlderPost(props: PostTarget & { readonly members: ReadonlyArray<SwarmMember> }) {
  const m = useMessages();
  const { environmentId, swarmId, number } = props;
  const result = useAtomValue(swarmForumPost({ environmentId, swarmId, number }));
  const page = AsyncResult.getOrElse(result, () => null);
  const post = page === null ? null : (swarmPostLookup(page.posts, number) ?? null);
  if (post !== null) {
    return (
      <Post
        environmentId={environmentId}
        swarmId={swarmId}
        post={post}
        member={props.members.find((member) => member.handle === post.authorHandle)}
      />
    );
  }
  return result._tag === "Initial" ? (
    <ListMessage icon="ellipsis" title={m(msg("Loading…"))} />
  ) : (
    <ListMessage icon="exclamationmark.triangle" title={m(msg("This post could not be loaded."))} />
  );
}

/** One forum post, opened from a chip that cites it: the loaded post, else fetched by number. */
export function SwarmPostScreen() {
  const theme = useTheme();
  const m = useMessages();
  const { environmentId, swarmId, number } = useRoute().params as DetailRoutes["SwarmPost"];
  const forum = useAtomValue(swarmForum({ environmentId, input: { swarmId } }), (result) => {
    const held = AsyncResult.getOrElse(result, () => null);
    return held === "deleted" ? null : held;
  });
  const members = forum?.swarm.members ?? [];
  const loaded = forum === null ? undefined : swarmPostLookup(forum.posts, number);
  // A server that does not page forums sends every post, so a post it lacks does not exist.
  const paged = useAtomValue(swarmForumPageAvailable(environmentId));
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      {loaded !== undefined ? (
        <Post
          environmentId={environmentId}
          swarmId={swarmId}
          post={loaded}
          member={members.find((member) => member.handle === loaded.authorHandle)}
        />
      ) : paged ? (
        <OlderPost
          environmentId={environmentId}
          swarmId={swarmId}
          number={number}
          members={members}
        />
      ) : (
        <ListMessage
          icon="exclamationmark.triangle"
          title={m(msg("This post could not be loaded."))}
        />
      )}
    </View>
  );
}
