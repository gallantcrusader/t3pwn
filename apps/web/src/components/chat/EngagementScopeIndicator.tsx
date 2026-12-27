import { useAtomValue } from "@effect/atom-react";
import {
  ENGAGEMENT_SCOPE_ENFORCEMENT_NOTE,
  projectEngagementScope,
} from "@t3tools/client-runtime/state/engagementScope";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages, Var } from "gt-react";
import { serverEnvironment } from "../../state/server";
import { Badge } from "../ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function EngagementScopeIndicator({
  environmentId,
  projectId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
}) {
  const gt = useGT();
  const m = useMessages();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const scope = projectEngagementScope(settings, projectId);
  if (scope === null) return null;
  return (
    <Tooltip>
      <TooltipTrigger render={<Badge variant="info" size="sm" />}>
        <T>
          Scope: <Var>{scope.allowedTargets.length}</Var>
        </T>
      </TooltipTrigger>
      <TooltipPopup>
        <div className="max-w-sm whitespace-pre-wrap break-words">
          {scope.allowedTargets.length === 0
            ? gt`No targets authorized`
            : scope.allowedTargets.join("\n")}
          {scope.notes ? `\n${scope.notes}` : ""}
          {`\n${m(ENGAGEMENT_SCOPE_ENFORCEMENT_NOTE)} ${gt`Edit in project Settings.`}`}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
