import { swarmMemberColor, swarmMemberTone } from "@t3tools/client-runtime/state/swarms";
import type { SwarmMemberState } from "@t3tools/contracts/swarm";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { SWARM_TONE_DOT_CLASS_NAME } from "./SwarmAgentStrip";

export function SwarmAvatar(props: {
  readonly handle: string;
  readonly ordinal: number;
  readonly state?: SwarmMemberState | undefined;
}) {
  const tone = props.state === undefined ? undefined : swarmMemberTone(props.state);
  const dot = tone === undefined ? null : SWARM_TONE_DOT_CLASS_NAME[tone];
  return (
    <View className={tone === "missing" ? "opacity-40" : undefined}>
      <View
        className="size-5 items-center justify-center rounded-full"
        style={{ backgroundColor: swarmMemberColor(props.ordinal) }}
      >
        <Text className="font-t3-bold text-xs text-white uppercase">
          {props.handle.slice(0, 1)}
        </Text>
      </View>
      {dot ? (
        <View className={cn("absolute -right-0.5 -bottom-0.5 size-2 rounded-full", dot)} />
      ) : null}
    </View>
  );
}
