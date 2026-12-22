import type { SwarmAgent, SwarmAgentTone } from "@t3tools/client-runtime/state/swarms";
import { View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";
import type { ThreadListProvider } from "../../state/thread-list-environments";

/** The colours of the thread list's folder dots. An idle or missing agent shows no dot. */
export const SWARM_TONE_DOT_CLASS_NAME: Record<SwarmAgentTone, string | null> = {
  working: "bg-adaptive-sky-600-400",
  attention: "bg-warning-foreground",
  failed: "bg-danger-foreground",
  done: "bg-adaptive-emerald-600-400",
  idle: null,
  missing: null,
};

const ICON_SIZE = 14;

/** A swarm's agents on its folder heading: each one's provider with a dot for its state. */
export function SwarmAgentStrip(props: {
  readonly agents: ReadonlyArray<SwarmAgent>;
  readonly providers: ReadonlyArray<ThreadListProvider> | undefined;
  readonly mutedTintClassName: string;
}) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="shrink-0 flex-row items-center gap-1"
    >
      {props.agents.map((agent) => {
        const dot = SWARM_TONE_DOT_CLASS_NAME[agent.tone];
        return (
          <View
            key={agent.threadId}
            className={agent.tone === "missing" ? "opacity-40" : undefined}
          >
            {agent.driverKind === undefined ? (
              <SymbolView
                name="robot"
                size={ICON_SIZE}
                tintColorClassName={props.mutedTintClassName}
              />
            ) : (
              <ProviderIcon
                provider={agent.driverKind}
                iconUrl={
                  props.providers?.find((provider) => provider.instanceId === agent.instanceId)
                    ?.iconUrl
                }
                size={ICON_SIZE}
              />
            )}
            {dot ? (
              <View className={cn("absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full", dot)} />
            ) : null}
          </View>
        );
      })}
    </View>
  );
}
