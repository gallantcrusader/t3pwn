import { useAtomValue } from "@effect/atom-react";
import { projectEngagementScope } from "@t3tools/client-runtime/state/engagementScope";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { engagementScopeEnvironment } from "../../state/engagementScope";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { SettingsSection } from "./settingsLayout";

export function EngagementScopeSettings({
  environmentId,
  projectId,
  label,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  label: string;
}) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const scope = projectEngagementScope(config?.settings, projectId);
  const canUpdate = useAtomValue(engagementScopeEnvironment.update.permissionAtom(environmentId));
  const save = useAtomCommand(engagementScopeEnvironment.update);
  const [draft, setDraft] = useState<{ targets: string; notes: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (config?.environment.capabilities.engagementScope !== true) return null;
  const targets = draft?.targets ?? scope?.allowedTargets.join("\n") ?? "";
  const notes = draft?.notes ?? scope?.notes ?? "";
  const update = async (clear: boolean) => {
    setPending(true);
    setError(null);
    const result = await save({
      environmentId,
      input: {
        projectId,
        scope: clear
          ? null
          : {
              allowedTargets: targets
                .split("\n")
                .map((target) => target.trim())
                .filter(Boolean),
              ...(notes ? { notes } : {}),
            },
      },
    });
    setPending(false);
    if (result._tag === "Success") setDraft(null);
    else
      setError(
        "Could not save scope. Use hosts, CIDRs, leading *.domain wildcards, HTTP(S) URL prefixes, or absolute repository paths.",
      );
  };
  return (
    <SettingsSection title={label}>
      <div className="space-y-3 p-3 sm:p-4">
        <p className="text-sm text-muted-foreground">
          Declare the targets agents may test, one per line. A saved empty list authorizes nothing;
          removing the scope turns checks off. Every agent is told the scope and can check a target
          against it. Claude is also refused out-of-scope URLs and addresses it passes to network
          tools. Other providers are not blocked, and this is not a sandbox.
        </p>
        <label className="block space-y-1 text-sm">
          Allowed targets
          <Textarea
            value={targets}
            disabled={!canUpdate || pending}
            onChange={(event) => setDraft({ targets: event.target.value, notes })}
            placeholder={
              "app.example.com\n*.lab.example.com\n192.0.2.0/24\nhttps://example.com/api\n/srv/repo"
            }
          />
        </label>
        <label className="block space-y-1 text-sm">
          Engagement notes
          <Textarea
            value={notes}
            disabled={!canUpdate || pending}
            onChange={(event) => setDraft({ targets, notes: event.target.value })}
          />
        </label>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button disabled={!canUpdate || pending} onClick={() => void update(false)}>
            Save scope
          </Button>
          <Button
            variant="outline"
            disabled={!canUpdate || pending || scope === null}
            onClick={() => void update(true)}
          >
            Remove scope
          </Button>
          {draft ? (
            <Button variant="ghost" disabled={pending} onClick={() => setDraft(null)}>
              Discard edits
            </Button>
          ) : null}
        </div>
      </div>
    </SettingsSection>
  );
}

export function BinaryAnalysisSettings({
  environmentId,
  label,
}: {
  environmentId: EnvironmentId;
  label: string;
}) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  if (config?.environment.capabilities.engagementScope !== true) return null;
  return (
    <SettingsSection title={label}>
      <BinaryCapabilities environmentId={environmentId} />
    </SettingsSection>
  );
}

function BinaryCapabilities({ environmentId }: { environmentId: EnvironmentId }) {
  const result = useAtomValue(
    engagementScopeEnvironment.binaryCapabilities({ environmentId, input: {} }),
  );
  return (
    <div className="space-y-1 p-3 text-sm text-muted-foreground sm:p-4">
      <p>Tools 0verse needs on this environment</p>
      {AsyncResult.isSuccess(result) ? (
        <ul>
          <li>Java runtime: {result.value.java ? "available" : "not detected"}</li>
          <li>Ghidra headless launcher: {result.value.ghidra ? "available" : "not detected"}</li>
          <li>0verse CLI: {result.value.zeroverse ? "available" : "not detected"}</li>
          <li>
            0verse MCP Python module: {result.value.zeroverseMcp ? "available" : "not detected"}
          </li>
        </ul>
      ) : (
        <p>
          {AsyncResult.isFailure(result) ? "Capability check failed." : "Checking installed tools…"}
        </p>
      )}
      <p>
        T3 Code does not install these or attach them to agents. Add the 0verse MCP server in your
        provider's own MCP configuration. A detected tool is not proof of a working decompiler or
        MCP connection.
      </p>
    </div>
  );
}
