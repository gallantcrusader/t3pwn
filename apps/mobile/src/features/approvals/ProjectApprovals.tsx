import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { ToolApprovalId } from "@t3tools/contracts/toolPolicy";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { policyApprovals, policyDecideApproval } from "../../state/policy";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";

/** Pending tool calls that wait for a human decision, answerable from a phone. */
export function PendingApprovals({ project }: { project: EnvironmentProject }) {
  const gt = useGT();
  const environmentId = project.environmentId;
  const atom = policyApprovals({
    environmentId,
    input: { status: "pending", limit: 50 },
  });
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const decide = useAtomCommand(policyDecideApproval);
  const canDecide = useAtomValue(policyDecideApproval.permissionAtom(environmentId));
  const [pending, setPending] = useState(false);
  const data = AsyncResult.getOrElse(result, () => null);
  const answer = async (id: string, decision: "allow" | "deny") => {
    setPending(true);
    await decide({
      environmentId,
      input: { id: ToolApprovalId.make(id), decision },
    });
    setPending(false);
    refresh();
  };
  return (
    <SettingsSection title={gt`Tool approvals`}>
      <View className="gap-3 p-4">
        {result._tag === "Failure" ? (
          <Text className="text-danger">
            <T>Could not load approvals. Refresh to try again.</T>
          </Text>
        ) : data === null ? (
          <Text>
            <T>Loading approvals…</T>
          </Text>
        ) : data.approvals.length === 0 ? (
          <Text>
            <T>No tool calls are waiting for approval.</T>
          </Text>
        ) : (
          data.approvals.map((approval) => (
            <View key={approval.id} className="gap-2 rounded-lg border border-border p-3">
              <Text className="text-sm font-medium">{approval.toolName}</Text>
              <Text className="text-xs text-foreground-muted" selectable>
                {approval.toolInputJson}
              </Text>
              {canDecide ? (
                <View className="flex-row gap-2">
                  <Button
                    label={gt`Allow`}
                    size="compact"
                    disabled={pending}
                    onPress={() => void answer(approval.id, "allow")}
                  />
                  <Button
                    label={gt`Deny`}
                    size="compact"
                    disabled={pending}
                    onPress={() => void answer(approval.id, "deny")}
                  />
                </View>
              ) : null}
            </View>
          ))
        )}
      </View>
    </SettingsSection>
  );
}
