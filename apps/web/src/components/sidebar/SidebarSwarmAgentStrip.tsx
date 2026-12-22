import {
  swarmAgentsEqual,
  swarmAgentToneLabel,
  type SwarmAgent,
} from "@t3tools/client-runtime/state/swarms";
import { useGT, useLocale, useMessages } from "gt-react";
import { BotIcon } from "lucide-react";
import { memo } from "react";
import { cn } from "~/lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { SWARM_TONE_DOT_CLASS_NAME } from "../swarms/SwarmAvatar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { SidebarProviderEntry } from "./SidebarThreadRow";

/**
 * A swarm folder's agents: each one's provider icon, with a dot for what its thread is doing.
 * It takes no clicks, so a click on it still opens or closes the folder it sits in.
 */
export const SidebarSwarmAgentStrip = memo(
  function SidebarSwarmAgentStrip(props: {
    agents: ReadonlyArray<SwarmAgent>;
    providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry>;
    tooltipDisabled: boolean;
  }) {
    const gt = useGT();
    const m = useMessages();
    const locale = useLocale();
    return (
      <SharedTooltipTrigger
        render={
          <span
            role="img"
            aria-label={gt`Agents: ${{
              agents: new Intl.ListFormat(locale).format(
                props.agents.map(
                  (agent) =>
                    gt({
                      context: "a swarm agent's name, then what it is doing",
                    })`${{ handle: agent.handle }}: ${{ state: swarmAgentToneLabel(agent.tone, m) }}`,
                ),
              ),
            }}`}
            className="flex shrink-0 items-center gap-0.75"
          />
        }
        label={
          <span className="flex flex-col gap-0.5">
            {props.agents.map((agent) => (
              <span key={agent.threadId} className="flex items-center gap-1.5">
                <span className="font-mono">{agent.handle}</span>
                <span aria-hidden>·</span>
                {props.providerEntryByInstanceId.get(agent.instanceId)?.displayName ??
                  agent.instanceId}
                <span aria-hidden>·</span>
                {swarmAgentToneLabel(agent.tone, m)}
              </span>
            ))}
          </span>
        }
        align="end"
        disabled={props.tooltipDisabled}
      >
        {props.agents.map((agent) => {
          const entry = props.providerEntryByInstanceId.get(agent.instanceId);
          const dot = SWARM_TONE_DOT_CLASS_NAME[agent.tone];
          return (
            <span key={agent.threadId} aria-hidden className="relative inline-flex shrink-0">
              {entry ? (
                <ProviderInstanceIcon
                  driverKind={entry.driverKind}
                  displayName={entry.displayName}
                  acpRegistryAgentId={entry.acpRegistryAgentId}
                  acpRegistryIconUrl={entry.acpRegistryIconUrl}
                  iconClassName={cn("size-3", agent.tone === "missing" && "opacity-40 grayscale")}
                />
              ) : (
                <BotIcon
                  className={cn("size-3 text-icon-muted", agent.tone === "missing" && "opacity-40")}
                />
              )}
              {dot ? (
                <span
                  className={cn(
                    "absolute -right-0.5 -bottom-0.5 z-30 size-1.5 rounded-full ring-1 ring-sidebar",
                    dot,
                  )}
                />
              ) : null}
            </span>
          );
        })}
      </SharedTooltipTrigger>
    );
  },
  (previous, next) =>
    previous.tooltipDisabled === next.tooltipDisabled &&
    previous.providerEntryByInstanceId === next.providerEntryByInstanceId &&
    swarmAgentsEqual(previous.agents, next.agents),
);
