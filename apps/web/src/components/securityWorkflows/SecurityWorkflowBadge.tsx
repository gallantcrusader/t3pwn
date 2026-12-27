import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { T, Var } from "gt-react";
import { securityWorkflowsEnvironment } from "../../state/securityWorkflows";
import { useEnvironmentQuery } from "../../state/query";
import { Badge } from "../ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { openSecurityWorkflowDialog } from "./dialogStore";

/** Marks a thread started from a security workflow template; opens that template's runs. */
export function SecurityWorkflowBadge({
  projectRef,
  templateId,
}: {
  readonly projectRef: ScopedProjectRef;
  readonly templateId: string;
}) {
  const query = useEnvironmentQuery(
    securityWorkflowsEnvironment.templates({ environmentId: projectRef.environmentId, input: {} }),
  );
  const name = query.data?.find((template) => template.id === templateId)?.name ?? templateId;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Badge
            variant="info"
            size="sm"
            render={<button type="button" />}
            onClick={() => openSecurityWorkflowDialog(projectRef, templateId)}
          />
        }
      >
        {name}
      </TooltipTrigger>
      <TooltipPopup side="top">
        <T>
          Started from the <Var>{name}</Var> security workflow. Click to see its runs.
        </T>
      </TooltipPopup>
    </Tooltip>
  );
}
