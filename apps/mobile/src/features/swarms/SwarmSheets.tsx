import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { swarmPostLookup } from "@t3tools/client-runtime/state/swarmPosts";
import { swarmFailureMessage } from "@t3tools/client-runtime/state/swarms";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { SwarmId } from "@t3tools/contracts/swarm";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { FitSheet } from "../../components/ui/FitSheet";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useEnvironmentQuery } from "../../state/query";
import { swarmForumPageAvailable, swarmForumPost, swarmsBoardWrite } from "../../state/swarms";
import { useAtomCommand } from "../../state/use-atom-command";
import { SWARM_CLAIM_STATEMENT_MAX_LENGTH, SwarmClaimCard } from "./SwarmBoard";
import { SwarmMediaHost } from "./SwarmMarkdown";
import {
  SwarmPostChip,
  SwarmPostContent,
  useSwarmAuthorName,
  useSwarmScene,
} from "./SwarmPostExtras";

export type SwarmPostParams = {
  readonly environmentId: string;
  readonly swarmId: string;
  readonly number: number;
};

/** One post, opened from a chip that cites it. A post the forum has not loaded is fetched alone. */
export function SwarmPostSheet({ route }: StaticScreenProps<SwarmPostParams>) {
  const gt = useGT();
  const navigation = useNavigation();
  const authorName = useSwarmAuthorName();
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const swarmId = SwarmId.make(route.params.swarmId);
  const number = Number(route.params.number);
  const { forum, forumError, deleted, board, projectRoot, sessionId } = useSwarmScene(
    environmentId,
    swarmId,
  );
  const pagingAvailable = useAtomValue(swarmForumPageAvailable(environmentId));
  const loaded = forum === null ? undefined : swarmPostLookup(forum.posts, number);
  const fetches = forum !== null && loaded === undefined && pagingAvailable;
  const page = useEnvironmentQuery(
    fetches ? swarmForumPost({ environmentId, swarmId, number }) : null,
  );
  const post = loaded ?? (page.data ? swarmPostLookup(page.data.posts, number) : undefined);
  const loading =
    forum === null
      ? forumError === null && !deleted
      : fetches && page.data === null && page.error === null;
  return (
    <FitSheet
      header={<SheetHeader title={gt`Post #${{ number }}`} onClose={() => navigation.goBack()} />}
    >
      <SwarmMediaHost>
        {forum === null || post === undefined ? (
          loading ? (
            <View className="items-center py-6">
              <AppActivityIndicator />
            </View>
          ) : (
            <Text className="py-6 text-center text-sm text-foreground-muted">
              <T>This post could not be loaded.</T>
            </Text>
          )
        ) : (
          <View className="gap-2">
            <View className="flex-row flex-wrap items-center gap-2">
              <Text className="font-t3-medium text-sm text-foreground">
                {authorName(post, sessionId)}
              </Text>
              <Text className="text-xs text-foreground-muted">
                <RelativeTime timestamp={post.createdAt} />
              </Text>
              {post.replyTo === null ? null : (
                <SwarmPostChip
                  environmentId={environmentId}
                  swarmId={swarmId}
                  number={post.replyTo}
                  posts={forum.posts}
                  sessionId={sessionId}
                  presented
                />
              )}
            </View>
            <SwarmPostContent
              environmentId={environmentId}
              swarm={forum.swarm}
              post={post}
              posts={forum.posts}
              board={board}
              projectRoot={projectRoot}
              sessionId={sessionId}
              presented
            />
          </View>
        )}
      </SwarmMediaHost>
    </FitSheet>
  );
}

export type SwarmClaimPickParams = {
  readonly environmentId: string;
  readonly swarmId: string;
  /** The post that becomes evidence for the claim picked here. */
  readonly post: number;
};

/**
 * "Add to board" on a post: a new claim, statement first, or one the board holds. Either way the
 * claim's page takes this sheet's place with the post filled in as evidence.
 */
export function SwarmClaimPickSheet({ route }: StaticScreenProps<SwarmClaimPickParams>) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const swarmId = SwarmId.make(route.params.swarmId);
  const { board, sessionId } = useSwarmScene(environmentId, swarmId);
  const write = useAtomCommand(swarmsBoardWrite);
  const canWrite = useAtomValue(swarmsBoardWrite.permissionAtom(environmentId));
  const [statement, setStatement] = useState("");
  const [adding, setAdding] = useState(false);
  const openClaim = (claim: number) =>
    navigation.dispatch(
      StackActions.replace("SwarmClaim", {
        environmentId: route.params.environmentId,
        swarmId: route.params.swarmId,
        claim,
        evidencePost: Number(route.params.post),
      }),
    );
  const add = async () => {
    setAdding(true);
    const result = await write({ environmentId, input: { swarmId, statement: statement.trim() } });
    setAdding(false);
    if (result._tag === "Success") openClaim(result.value.claim);
    else {
      Dialog.alert(
        gt`Could not add the claim`,
        swarmFailureMessage(squashAtomCommandFailure(result), m),
      );
    }
  };
  return (
    <FitSheet
      avoidsKeyboard
      keyboardShouldPersistTaps="handled"
      header={<SheetHeader title={gt`Add to board`} onClose={() => navigation.goBack()} />}
    >
      {canWrite ? (
        <View className="gap-2">
          <Text className="font-t3-medium text-sm text-foreground-muted">
            <T>New claim</T>
          </Text>
          <TextInput
            accessibilityLabel={gt`Add a claim`}
            multiline
            maxLength={SWARM_CLAIM_STATEMENT_MAX_LENGTH}
            placeholder={gt`One short statement that can be checked`}
            placeholderTextColorClassName="accent-foreground-muted"
            value={statement}
            onChangeText={setStatement}
            editable={!adding}
            className="max-h-28 min-h-11 rounded-2xl border border-border px-4 py-2.5 text-base text-foreground"
          />
          <Button
            label={gt({ context: "verb, puts a new claim on the evidence board" })`Add`}
            accessibilityLabel={gt`Add a claim`}
            tone="contrast"
            disabled={adding || statement.trim() === ""}
            loading={adding}
            onPress={() => void add()}
          />
        </View>
      ) : (
        <Text className="text-sm text-foreground-muted">
          <T>You can read this board but not change it.</T>
        </Text>
      )}
      {[...board.claims].reverse().map((claim) => (
        <SwarmClaimCard
          key={claim.number}
          claim={claim}
          sessionId={sessionId}
          showColumn
          onPress={() => openClaim(claim.number)}
        />
      ))}
    </FitSheet>
  );
}
