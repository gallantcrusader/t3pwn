import { swarmMemberColor } from "@t3tools/client-runtime/state/swarms";
import type { SwarmMemberState } from "@t3tools/contracts";
import { UserIcon } from "lucide-react";
import { cn } from "../../lib/utils";

const STATE_DOT: Record<SwarmMemberState, string> = {
  working: "bg-success",
  waiting: "bg-warning",
  idle: "bg-muted-foreground/50",
  missing: "bg-destructive",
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
  return (
    <span
      aria-hidden
      className="relative inline-flex size-5 shrink-0 items-center justify-center rounded-full text-2xs leading-none font-semibold text-white uppercase"
      style={{ backgroundColor: swarmMemberColor(ordinal) }}
    >
      {handle.slice(0, 1)}
      {state === undefined ? null : (
        <span
          className={cn(
            "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-background",
            STATE_DOT[state],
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
