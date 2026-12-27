import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ToolApprovalId, ToolPolicyAction } from "@t3tools/contracts/toolPolicy";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useEnvironments } from "../../state/environments";
import {
  policyApprovals,
  policyAudit,
  policyCreateRule,
  policyDecideApproval,
  policyRules,
} from "../../state/policy";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { WorkspacePageContainer } from "../WorkspacePageContainer";

const ACTIONS: ReadonlyArray<ToolPolicyAction> = ["allow", "deny", "ask"];

export function ApprovalsPage() {
  const environmentId = useEnvironments().environments[0]?.environmentId;
  if (environmentId === undefined) {
    return (
      <WorkspacePageContainer width="expanded">
        <h1 className="text-xl font-semibold">
          <T>Approvals</T>
        </h1>
        <p className="text-muted-foreground">
          <T>Connect an environment to inspect tool approvals.</T>
        </p>
      </WorkspacePageContainer>
    );
  }
  return <Approvals environmentId={environmentId} />;
}

function Approvals({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const approvalsAtom = policyApprovals({
    environmentId,
    input: { status: "pending", limit: 100 },
  });
  const rulesAtom = policyRules({ environmentId, input: {} });
  const auditAtom = policyAudit({ environmentId, input: { limit: 50 } });
  const approvals = AsyncResult.getOrElse(useAtomValue(approvalsAtom), () => null);
  const rules = AsyncResult.getOrElse(useAtomValue(rulesAtom), () => null);
  const audit = AsyncResult.getOrElse(useAtomValue(auditAtom), () => null);
  const refreshApprovals = useAtomRefresh(approvalsAtom);
  const refreshRules = useAtomRefresh(rulesAtom);
  const refreshAudit = useAtomRefresh(auditAtom);
  const decide = useAtomCommand(policyDecideApproval);
  const createRule = useAtomCommand(policyCreateRule);
  const [pending, setPending] = useState(false);
  const [pattern, setPattern] = useState("");
  const [action, setAction] = useState<ToolPolicyAction>("ask");
  const decideApproval = async (id: ToolApprovalId, decision: "allow" | "deny") => {
    setPending(true);
    const outcome = await decide({ environmentId, input: { id, decision } });
    setPending(false);
    if (outcome._tag === "Success") {
      refreshApprovals();
      refreshAudit();
    }
  };
  const addRule = async () => {
    const toolPattern = pattern.trim();
    if (toolPattern.length === 0 || pending) return;
    setPending(true);
    const outcome = await createRule({
      environmentId,
      input: { toolPattern, action, priority: 0 },
    });
    setPending(false);
    if (outcome._tag === "Success") {
      setPattern("");
      refreshRules();
    }
  };
  return (
    <WorkspacePageContainer width="expanded">
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold">
          <T>Approvals</T>
        </h1>
        <section className="rounded-lg border p-3">
          <h2 className="font-medium">
            <T>Pending tool calls</T>
          </h2>
          {approvals === null ? (
            <p className="text-muted-foreground">
              <T>Loading approvals…</T>
            </p>
          ) : approvals.approvals.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <T>No calls are waiting for approval.</T>
            </p>
          ) : (
            <ul className="mt-2 grid gap-2">
              {approvals.approvals.map((approval) => (
                <li key={approval.id} className="rounded border p-2 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{approval.toolName}</span>
                    <span className="text-xs text-muted-foreground">{approval.requestedAt}</span>
                  </div>
                  <pre className="mt-1 max-h-32 overflow-auto text-xs">
                    {approval.toolInputJson}
                  </pre>
                  <div className="mt-2 flex gap-2">
                    <Button
                      size="compact"
                      disabled={pending}
                      onClick={() => void decideApproval(approval.id, "allow")}
                    >{gt`Allow`}</Button>
                    <Button
                      variant="outline"
                      size="compact"
                      disabled={pending}
                      onClick={() => void decideApproval(approval.id, "deny")}
                    >{gt`Deny`}</Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="rounded-lg border p-3">
          <h2 className="font-medium">
            <T>Policy rules</T>
          </h2>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <Input
              value={pattern}
              onChange={(event) => setPattern(event.target.value)}
              placeholder={gt`Bash(git push --force) or assessment_*`}
              className="min-w-64 flex-1"
            />
            <Select
              value={action}
              onValueChange={(value) => {
                if (value !== null) setAction(value as ToolPolicyAction);
              }}
              items={ACTIONS.map((entry) => ({ value: entry, label: entry }))}
            >
              <SelectTrigger aria-label={gt`Policy action`} className="w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {ACTIONS.map((entry) => (
                  <SelectItem key={entry} value={entry}>
                    {entry}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Button
              size="compact"
              disabled={pending || pattern.trim().length === 0}
              onClick={() => void addRule()}
            >{gt`Add rule`}</Button>
          </div>
          {rules === null ? null : (
            <ul className="mt-2 grid gap-1 text-sm">
              {rules.rules.map((rule) => (
                <li key={rule.id} className="font-mono text-xs">
                  {rule.toolPattern} → {rule.action} {rule.builtin ? "(built-in)" : ""}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="rounded-lg border p-3">
          <h2 className="font-medium">
            <T>Recent audit</T>
          </h2>
          {audit === null ? null : audit.entries.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <T>No tool calls recorded yet.</T>
            </p>
          ) : (
            <ul className="mt-2 grid gap-1 text-xs">
              {audit.entries.slice(0, 20).map((entry) => (
                <li key={entry.id}>
                  {entry.createdAt} · {entry.toolName} → {entry.effectiveAction} ({entry.status})
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </WorkspacePageContainer>
  );
}
