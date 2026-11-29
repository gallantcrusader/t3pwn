import { useAtomValue } from "@effect/atom-react";
import { projectEngagementScope } from "@t3tools/client-runtime/state/engagementScope";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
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
  const gt = useGT();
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
        gt(
          "Could not save scope. Use hosts, CIDRs, leading *.domain wildcards, HTTP(S) URL prefixes, or absolute repository paths.",
        ),
      );
  };
  return (
    <SettingsSection title={label}>
      <div className="space-y-3 p-3 sm:p-4">
        <p className="text-sm text-muted-foreground">
          <T>
            Declare the targets agents may test, one per line. A saved empty list authorizes
            nothing; removing the scope turns checks off. Every agent is told the scope and can
            check a target against it. Claude is also refused out-of-scope URLs and addresses it
            passes to network tools. Other providers are not blocked, and this is not a sandbox.
          </T>
        </p>
        <label className="block space-y-1 text-sm">
          <T>Allowed targets</T>
          <Textarea
            value={targets}
            disabled={!canUpdate || pending}
            onChange={(event) => setDraft({ targets: event.target.value, notes })}
            placeholder={
              // oxlint-disable-next-line t3code/no-untranslated-copy -- example hostnames, CIDRs, URLs and paths, not copy
              "app.example.com\n*.lab.example.com\n192.0.2.0/24\nhttps://example.com/api\n/srv/repo"
            }
          />
        </label>
        <label className="block space-y-1 text-sm">
          <T>Engagement notes</T>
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
            <T>Save scope</T>
          </Button>
          <Button
            variant="outline"
            disabled={!canUpdate || pending || scope === null}
            onClick={() => void update(true)}
          >
            <T>Remove scope</T>
          </Button>
          {draft ? (
            <Button variant="ghost" disabled={pending} onClick={() => setDraft(null)}>
              <T>Discard edits</T>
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
  const gt = useGT();
  const result = useAtomValue(
    engagementScopeEnvironment.binaryCapabilities({ environmentId, input: {} }),
  );
  return (
    <div className="space-y-1 p-3 text-sm text-muted-foreground sm:p-4">
      <p>
        <T>Tools 0verse needs on this environment</T>
      </p>
      {AsyncResult.isSuccess(result) ? (
        <ul>
          <li>
            {result.value.java ? <T>Java runtime: available</T> : <T>Java runtime: not detected</T>}
          </li>
          <li>
            {result.value.ghidra ? (
              <T>Ghidra headless launcher: available</T>
            ) : (
              <T>Ghidra headless launcher: not detected</T>
            )}
          </li>
          <li>
            {result.value.zeroverse ? (
              <T>0verse CLI: available</T>
            ) : (
              <T>0verse CLI: not detected</T>
            )}
          </li>
          <li>
            {result.value.zeroverseMcp ? (
              <T>0verse MCP Python module: available</T>
            ) : (
              <T>0verse MCP Python module: not detected</T>
            )}
          </li>
        </ul>
      ) : (
        <p>
          {AsyncResult.isFailure(result)
            ? gt("Capability check failed.")
            : gt("Checking installed tools…")}
        </p>
      )}
      <p>
        <T>
          T3 Code does not install these or attach them to agents. Add the 0verse MCP server in your
          provider's own MCP configuration. A detected tool is not proof of a working decompiler or
          MCP connection.
        </T>
      </p>
    </div>
  );
}
