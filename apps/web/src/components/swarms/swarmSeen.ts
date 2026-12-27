import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SwarmId } from "@t3tools/contracts/swarm";
import * as Schema from "effect/Schema";
import { getLocalStorageItem, setLocalStorageItem } from "../../hooks/useLocalStorage";

const keyFor = (environmentId: EnvironmentId, swarmId: SwarmId) =>
  `t3code:swarm-seen:v1:${environmentId}:${swarmId}`;

/** The newest post this browser has shown for the swarm, or null before its first visit. */
export function readSwarmSeen(environmentId: EnvironmentId, swarmId: SwarmId): number | null {
  try {
    return getLocalStorageItem(keyFor(environmentId, swarmId), Schema.Number);
  } catch {
    return null;
  }
}

export function writeSwarmSeen(environmentId: EnvironmentId, swarmId: SwarmId, number: number) {
  try {
    setLocalStorageItem(keyFor(environmentId, swarmId), number, Schema.Number);
  } catch {
    // Storage can be full or blocked; the NEW markers then start over on the next visit.
  }
}
