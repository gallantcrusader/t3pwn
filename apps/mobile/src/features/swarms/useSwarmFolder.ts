import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  swarmAgentToneLabel,
  swarmFailureMessage,
  type SwarmAgent,
} from "@t3tools/client-runtime/state/swarms";
import type { ThreadListGroupHeading } from "@t3tools/client-runtime/state/thread-list";
import { swarmIdFromGroupId } from "@t3tools/contracts/swarm";
import type { MenuAction } from "@react-native-menu/menu";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { swarmsResume, swarmsStop } from "../../state/swarms";
import { useAtomCommand } from "../../state/use-atom-command";

const ACTION_IDS = { forum: "swarm:forum", stop: "swarm:stop", resume: "swarm:resume" } as const;

/** What a swarm's folder adds to a thread group's heading. */
export interface SwarmFolder {
  /** Listed before the group's own menu items. */
  readonly actions: MenuAction[];
  readonly onAction: (event: string) => void;
  /** Null until this client has loaded the swarm. */
  readonly agents: ReadonlyArray<SwarmAgent> | null;
  /** Each agent's handle and state, for the heading's accessibility label. */
  readonly agentsLabel: string | null;
}

export function useSwarmFolder(
  heading: Pick<ThreadListGroupHeading, "group" | "environmentIds" | "swarm">,
): SwarmFolder {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const environmentId = heading.environmentIds[0]!;
  const canStop = useAtomValue(swarmsStop.permissionAtom(environmentId));
  const canResume = useAtomValue(swarmsResume.permissionAtom(environmentId));
  const stop = useAtomCommand(swarmsStop);
  const resume = useAtomCommand(swarmsResume);
  const { swarm } = heading;
  const swarmId = swarm?.id ?? swarmIdFromGroupId(heading.group.id);
  const run = async (action: "stop" | "resume") => {
    if (swarm === null) return;
    const result = await (action === "stop"
      ? stop({ environmentId, input: { swarmId: swarm.id } })
      : resume({ environmentId, input: { swarmId: swarm.id, creationSource: "mobile" } }));
    if (result._tag === "Success") return;
    Dialog.alert(
      action === "stop" ? gt`Could not stop the swarm` : gt`Could not resume the swarm`,
      swarmFailureMessage(squashAtomCommandFailure(result), m),
    );
  };
  return {
    actions: [
      { id: ACTION_IDS.forum, title: gt`Open forum`, image: "bubble.left.and.bubble.right" },
      ...(swarm === null
        ? []
        : [
            swarm.status === "running"
              ? {
                  id: ACTION_IDS.stop,
                  title: gt`Stop swarm`,
                  image: "stop.fill",
                  attributes: { disabled: !canStop },
                }
              : {
                  id: ACTION_IDS.resume,
                  title: gt`Resume swarm`,
                  image: "play.fill",
                  attributes: { disabled: !canResume },
                },
          ]),
    ],
    onAction: (event) => {
      if (event === ACTION_IDS.forum && swarmId !== undefined) {
        navigation.dispatch(StackActions.push("Swarm", { environmentId, swarmId }));
      }
      if (event === ACTION_IDS.stop && canStop) void run("stop");
      if (event === ACTION_IDS.resume && canResume) void run("resume");
    },
    agents: swarm?.agents ?? null,
    agentsLabel:
      swarm === null
        ? null
        : swarm.agents
            .map(
              (agent) =>
                gt`${{ handle: agent.handle }}: ${{ state: swarmAgentToneLabel(agent.tone, m) }}`,
            )
            .join(", "),
  };
}
