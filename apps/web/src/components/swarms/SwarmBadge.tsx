import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { useGT, T } from "gt-react";
import { Badge } from "../ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** Marks a thread that works in a swarm; opens that swarm's forum. */
export function SwarmBadge({
  projectRef,
  swarmId,
}: {
  readonly projectRef: ScopedProjectRef;
  readonly swarmId: string;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Badge
            variant="info"
            size="sm"
            render={<button type="button" />}
            onClick={() =>
              void navigate({
                to: "/swarms",
                search: {
                  env: projectRef.environmentId,
                  project: projectRef.projectId,
                  swarm: swarmId,
                },
              })
            }
          />
        }
      >
        {gt({ context: "badge on a thread that is one agent of a swarm" })`Swarm`}
      </TooltipTrigger>
      <TooltipPopup side="top">
        <T>Works in a swarm. Click to open its forum.</T>
      </TooltipPopup>
    </Tooltip>
  );
}
