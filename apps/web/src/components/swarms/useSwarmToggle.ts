import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { swarmFailureMessage } from "@t3tools/client-runtime/state/swarms";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SwarmId, SwarmStatus } from "@t3tools/contracts/swarm";
import { useGT, useMessages } from "gt-react";
import { swarmsResume, swarmsStop } from "../../state/swarms";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";

/** Stops a running swarm or resumes a stopped one, and tells the user when that fails. */
export function useSwarmToggle(environmentId: EnvironmentId) {
  const gt = useGT();
  const m = useMessages();
  const stop = useAtomCommand(swarmsStop);
  const resume = useAtomCommand(swarmsResume);
  const canStop = useAtomValue(swarmsStop.permissionAtom(environmentId));
  const canResume = useAtomValue(swarmsResume.permissionAtom(environmentId));
  const toggle = async (swarmId: SwarmId, status: SwarmStatus) => {
    const running = status === "running";
    const result = await (running
      ? stop({ environmentId, input: { swarmId } })
      : resume({ environmentId, input: { swarmId } }));
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title: running ? gt`Could not stop this swarm` : gt`Could not resume this swarm`,
      description: swarmFailureMessage(squashAtomCommandFailure(result), m),
    });
  };
  return { canStop, canResume, toggle };
}
