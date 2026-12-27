import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { FindingId } from "@t3tools/contracts/finding";
import { useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import { Badge } from "../ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** Marks a thread started from a finding; opens that finding. */
export function FindingBadge({
  projectRef,
  findingId,
}: {
  readonly projectRef: ScopedProjectRef;
  readonly findingId: string;
}) {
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
                to: "/findings",
                search: { ...projectRef, findingId: FindingId.make(findingId) },
              })
            }
          />
        }
      >
        <T>Finding</T>
      </TooltipTrigger>
      <TooltipPopup side="top">
        <T>Started from a finding. Click to open it.</T>
      </TooltipPopup>
    </Tooltip>
  );
}
