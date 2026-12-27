import {
  swarmMemberColor,
  swarmMemberTone,
  type SwarmAgent,
  type SwarmAgentTone,
} from "@t3tools/client-runtime/state/swarms";
import type { ThreadListProvider } from "@t3tools/client-runtime/state/thread-list-environments";
import type { SwarmMemberState } from "@t3tools/contracts/swarm";
import { Text, View } from "nitro-ui-renderer";

import { type Theme, useTheme } from "../../ui/theme.ts";
import { ProviderIcon } from "../modelPicker/ProviderIcon.tsx";

/** The thread list's status colours; an idle or deleted agent has no dot. */
const TONE_COLOR: Record<SwarmAgentTone, ((theme: Theme) => string) | null> = {
  working: (theme) => theme.working,
  attention: (theme) => theme.warningForeground,
  failed: (theme) => theme.danger,
  done: (theme) => theme.online,
  idle: null,
  missing: null,
};

const MISSING_OPACITY = 0.3;
const DOT_SIZE = 8;
const DOT_LAYOUT = {
  position: "absolute" as const,
  right: -3,
  bottom: -3,
  width: DOT_SIZE,
  height: DOT_SIZE,
  borderWidth: 1,
};
const STRIP_ICON_SIZE = 14;
const STRIP_LAYOUT = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: 7,
  flexShrink: 0,
  paddingRight: 3,
};
const STRIP_ICON_LAYOUT = { width: STRIP_ICON_SIZE, height: STRIP_ICON_SIZE };

/** A dot over its parent's bottom-right corner, ringed in `surface` so it reads on any icon. */
function PresenceDot(props: { readonly tone: SwarmAgentTone; readonly surface: string }) {
  const theme = useTheme();
  const color = TONE_COLOR[props.tone];
  if (color === null) return null;
  return (
    <View
      layout={DOT_LAYOUT}
      style={{
        background: color(theme),
        cornerRadius: DOT_SIZE / 2,
        borderColor: props.surface,
      }}
    />
  );
}

/** A swarm folder's agents, in the order given: each one's provider mark with its state dot. */
export function SwarmAgentStrip(props: {
  readonly agents: ReadonlyArray<SwarmAgent>;
  readonly providers: ReadonlyArray<ThreadListProvider> | undefined;
  /** The colour behind the strip. */
  readonly surface: string;
}) {
  return (
    <View isUserInteractionEnabled={false} layout={STRIP_LAYOUT}>
      {props.agents.map((agent) => (
        <View key={agent.threadId} layout={STRIP_ICON_LAYOUT}>
          <ProviderIcon
            driver={agent.driverKind ?? ""}
            size={STRIP_ICON_SIZE}
            iconUrl={
              props.providers?.find((provider) => provider.instanceId === agent.instanceId)?.iconUrl
            }
            opacity={agent.tone === "missing" ? MISSING_OPACITY : 1}
          />
          <PresenceDot tone={agent.tone} surface={props.surface} />
        </View>
      ))}
    </View>
  );
}

/** A member's coloured initial; with `state`, its dot as the thread list colours it. */
export function SwarmAvatar(props: {
  readonly handle: string;
  readonly ordinal: number;
  readonly size?: number;
  readonly state?: SwarmMemberState;
  /** The colour behind the avatar, for the dot's ring. */
  readonly surface?: string;
}) {
  const theme = useTheme();
  const size = props.size ?? 20;
  const tone = props.state === undefined ? "idle" : swarmMemberTone(props.state);
  return (
    <View layout={{ width: size, height: size }}>
      <View
        layout={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}
        style={{
          background: swarmMemberColor(props.ordinal),
          cornerRadius: size / 2,
          opacity: tone === "missing" ? MISSING_OPACITY : 1,
        }}
      >
        <Text fontSize={Math.round(size * 0.55)} fontWeight="bold" color="#ffffff">
          {props.handle.slice(0, 1).toUpperCase()}
        </Text>
      </View>
      <PresenceDot tone={tone} surface={props.surface ?? theme.screen} />
    </View>
  );
}
