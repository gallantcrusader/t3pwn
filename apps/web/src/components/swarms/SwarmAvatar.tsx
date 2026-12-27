import {
  swarmMemberColor,
  swarmMemberTone,
  type SwarmAgentTone,
} from "@t3tools/client-runtime/state/swarms";
import type { SwarmMemberState } from "@t3tools/contracts/swarm";
import { UserIcon } from "lucide-react";
import { cn } from "../../lib/utils";

// The colors thread rows and project folders give the same states. Idle and missing draw no dot.
export const SWARM_TONE_DOT_CLASS_NAME: Record<SwarmAgentTone, string | null> = {
  working: "bg-info",
  attention: "bg-warning",
  failed: "bg-error",
  done: "bg-success",
  idle: null,
  missing: null,
};

/** A member's coloured initial; the dot shows what its thread is doing. */
export function SwarmAvatar({
  handle,
  ordinal,
  state,
}: {
  readonly handle: string;
  readonly ordinal: number;
  readonly state?: SwarmMemberState | undefined;
}) {
  const tone = state === undefined ? undefined : swarmMemberTone(state);
  const dot = tone === undefined ? null : SWARM_TONE_DOT_CLASS_NAME[tone];
  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex size-5 shrink-0 items-center justify-center rounded-full text-2xs leading-none font-semibold text-white uppercase",
        tone === "missing" && "opacity-40",
      )}
      style={{ backgroundColor: swarmMemberColor(ordinal) }}
    >
      {handle.slice(0, 1)}
      {dot === null ? null : (
        <span
          className={cn(
            "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-background",
            dot,
          )}
        />
      )}
    </span>
  );
}

/** A person's post: no handle, no colour of its own and no thread behind it. */
export function SwarmPersonAvatar() {
  return (
    <span
      aria-hidden
      className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-foreground text-background"
    >
      <UserIcon className="size-3" />
    </span>
  );
}
