import { useAtomValue } from "@effect/atom-react";
import { EMPTY_SWARM_BOARD } from "@t3tools/client-runtime/state/swarmBoard";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentSession } from "../../state/server.ts";
import { swarmBoard } from "../../state/swarms.ts";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { AddSwarmClaim, SwarmClaimCard } from "./SwarmBoard.tsx";

/**
 * "Add to board" on a post: a new claim, or one the board holds, takes the post as evidence. The
 * claim's screen takes this one's place with its Add evidence form filled in for that post.
 */
export function SwarmClaimPickerScreen() {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environmentId, swarmId, post } = useRoute().params as DetailRoutes["SwarmClaimPicker"];
  const board = useAtomValue(swarmBoard({ environmentId, input: { swarmId } }), (result) =>
    AsyncResult.getOrElse(result, () => EMPTY_SWARM_BOARD),
  );
  const sessionId = useAtomValue(
    environmentSession.sessionStateAtom(environmentId),
    (result) => AsyncResult.getOrElse(result, () => null)?.sessionId ?? null,
  );
  // The claim someone means is most often one that just changed.
  const claims = board.claims.toSorted((left, right) => right.revision - left.revision);
  const open = (claim: number) =>
    navigation.replace("SwarmClaim", { environmentId, swarmId, claim, evidencePost: post });
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <ScrollPage
        lazy
        paddingTop={16}
        paddingBottom={32}
        paddingHorizontal={20}
        background={theme.screen}
      >
        <View key="new" layout={{ paddingBottom: 16 }}>
          <AddSwarmClaim
            environmentId={environmentId}
            swarmId={swarmId}
            label={m(msg("New claim"))}
            draftKey={`${environmentId}:${swarmId}:post:${post}`}
            onAdded={open}
          />
        </View>
        {claims.map((claim) => (
          <SwarmClaimCard
            key={claim.number}
            claim={claim}
            sessionId={sessionId}
            showColumn
            onOpen={open}
          />
        ))}
      </ScrollPage>
    </View>
  );
}
