import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  projectEngagementScope,
  projectScopeRevision,
} from "@t3tools/client-runtime/state/engagementScope";
import type {
  EngagementScope,
  EnvironmentId,
  ProjectId,
  ScopeAuditEntry,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useClientSettings } from "../../hooks/useSettings";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { engagementScopeEnvironment } from "../../state/engagementScope";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import {
  parseScopeTargets,
  reapplyScopeEdits,
  scopeTargetDiff,
} from "./engagementScopeSettings.logic";
import { SettingsSection } from "./settingsLayout";

interface ScopeDraft {
  readonly base: EngagementScope | null;
  readonly baseRevision: number;
  readonly targets: string;
  readonly notes: string;
}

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
  const streamedScope = projectEngagementScope(config?.settings, projectId);
  const streamedRevision = projectScopeRevision(config?.settings, projectId)?.revision ?? 0;
  const canUpdate = useAtomValue(engagementScopeEnvironment.update.permissionAtom(environmentId));
  const canRestore = useAtomValue(engagementScopeEnvironment.restore.permissionAtom(environmentId));
  const save = useAtomCommand(engagementScopeEnvironment.update, { reportFailure: false });
  const restore = useAtomCommand(engagementScopeEnvironment.restore, { reportFailure: false });
  const [draft, setDraft] = useState<ScopeDraft | null>(null);
  const [saved, setSaved] = useState<ScopeAuditEntry | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflictRevision, setConflictRevision] = useState<number | null>(null);

  if (config?.environment.capabilities.engagementScope !== true) return null;

  const awaitingStream = saved !== null && saved.revision > streamedRevision;
  const scope = awaitingStream ? saved.after : streamedScope;
  const revision = awaitingStream ? saved.revision : streamedRevision;
  const versioned = config.settings.engagementScopeRevisions !== undefined;
  const hasConflict =
    conflictRevision !== null || (draft !== null && draft.baseRevision !== revision);
  const waitingForLatest = conflictRevision !== null && conflictRevision > revision;
  const showDraft = draft !== null && !hasConflict;
  const targets = showDraft ? draft.targets : (scope?.allowedTargets.join("\n") ?? "");
  const notes = showDraft ? draft.notes : (scope?.notes ?? "");
  const canEdit = versioned && canUpdate && !pending && !waitingForLatest;

  const editDraft = (next: { targets: string; notes: string }) => {
    setDraft({ base: scope, baseRevision: revision, ...next });
    setConflictRevision(null);
    setError(null);
  };

  const submit = async (action: "save" | "remove" | { restoreRevision: number }) => {
    setPending(true);
    setError(null);
    setConflictRevision(null);
    const result =
      typeof action === "object"
        ? await restore({
            environmentId,
            input: { projectId, baseRevision: revision, revision: action.restoreRevision },
          })
        : await save({
            environmentId,
            input: {
              projectId,
              baseRevision: action === "save" ? (draft?.baseRevision ?? revision) : revision,
              scope:
                action === "remove"
                  ? null
                  : { allowedTargets: parseScopeTargets(targets), ...(notes ? { notes } : {}) },
            },
          });
    setPending(false);
    if (result._tag === "Success") {
      setSaved(result.value);
      setDraft(null);
      return;
    }
    const failure = Option.getOrUndefined(AsyncResult.error(result));
    if (failure?._tag === "ScopeRevisionConflict") {
      setConflictRevision(failure.currentRevision);
    } else if (failure?._tag === "EngagementScopeError" && failure.operation === "validate") {
      setError(
        gt(
          "Use hosts, CIDRs, leading *.domain wildcards, HTTP(S) URL prefixes, or absolute repository paths.",
        ),
      );
    } else {
      setError(gt("Could not change the engagement scope."));
    }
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
            disabled={!canEdit || (hasConflict && draft !== null)}
            onChange={(event) => editDraft({ targets: event.target.value, notes })}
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
            disabled={!canEdit || (hasConflict && draft !== null)}
            onChange={(event) => editDraft({ targets, notes: event.target.value })}
          />
        </label>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {hasConflict ? (
          <p role="alert" className="text-sm text-destructive">
            {waitingForLatest
              ? gt("The scope changed elsewhere. Waiting for the latest revision…")
              : gt("The scope changed elsewhere. The latest revision is shown above.")}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {hasConflict && draft !== null ? (
            <Button
              disabled={!canEdit}
              onClick={() => editDraft(reapplyScopeEdits(draft.base, draft, scope))}
            >
              <T>Reapply my edits</T>
            </Button>
          ) : (
            <Button disabled={!canEdit} onClick={() => void submit("save")}>
              <T>Save scope</T>
            </Button>
          )}
          <Button
            variant="outline"
            disabled={!canEdit || scope === null || (hasConflict && draft !== null)}
            onClick={() => void submit("remove")}
          >
            <T>Remove scope</T>
          </Button>
          {draft !== null ? (
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => {
                setDraft(null);
                setError(null);
                if (!waitingForLatest) setConflictRevision(null);
              }}
            >
              <T>Discard edits</T>
            </Button>
          ) : null}
        </div>
        {!versioned ? (
          <p className="text-sm text-muted-foreground">
            <T>Update this environment to edit its engagement scope.</T>
          </p>
        ) : (
          <ScopeHistory
            key={revision}
            environmentId={environmentId}
            projectId={projectId}
            revision={revision}
            canRestore={canRestore}
            restoreDisabled={pending || waitingForLatest || draft !== null}
            onRestore={(restoreRevision) => void submit({ restoreRevision })}
          />
        )}
      </div>
    </SettingsSection>
  );
}

function ScopeHistory({
  environmentId,
  projectId,
  revision,
  canRestore,
  restoreDisabled,
  onRestore,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  revision: number;
  canRestore: boolean;
  restoreDisabled: boolean;
  onRestore: (revision: number) => void;
}) {
  const [cursors, setCursors] = useState<ReadonlyArray<number>>([]);
  const beforeRevision = cursors.at(-1) ?? revision + 1;
  const historyAtom = engagementScopeEnvironment.history({
    environmentId,
    input: { projectId, beforeRevision },
  });
  const history = useAtomValue(historyAtom);
  const retry = useAtomRefresh(historyAtom);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const gt = useGT();
  const page = AsyncResult.isSuccess(history) ? history.value : null;
  const next = page?.nextBeforeRevision ?? null;

  return (
    <div className="space-y-2 border-t pt-3 text-sm">
      <h3 className="font-medium">
        <T>Scope history</T>
      </h3>
      {AsyncResult.isFailure(history) ? (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-destructive">
            <T>Could not load scope history.</T>
          </p>
          <Button variant="ghost" size="sm" onClick={retry}>
            <T>Retry</T>
          </Button>
        </div>
      ) : page === null ? (
        <p className="text-muted-foreground">
          <T>Loading scope history…</T>
        </p>
      ) : page.entries.length === 0 ? (
        <p className="text-muted-foreground">
          <T>No scope revisions yet.</T>
        </p>
      ) : (
        <ul className="divide-y">
          {page.entries.map((entry) => (
            <li key={entry.revision} className="space-y-1 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 break-words">
                  {gt("Revision {revision} · {author} · {time}", {
                    revision: entry.revision,
                    author: entry.changedBy ?? gt("Unknown author"),
                    time: formatDateTimeTimestamp(entry.changedAt, timestampFormat),
                  })}
                </p>
                {canRestore && entry.revision !== revision ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={restoreDisabled}
                    aria-label={gt("Restore revision {revision}", { revision: entry.revision })}
                    onClick={() => onRestore(entry.revision)}
                  >
                    <T>Restore</T>
                  </Button>
                ) : null}
              </div>
              <ScopeDiff before={entry.before} after={entry.after} />
            </li>
          ))}
        </ul>
      )}
      {cursors.length > 0 || next !== null ? (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={cursors.length === 0}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            <T>Newer revisions</T>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={next === null}
            onClick={() => {
              if (next !== null) setCursors([...cursors, next]);
            }}
          >
            <T>Older revisions</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function ScopeDiff({
  before,
  after,
}: {
  before: EngagementScope | null;
  after: EngagementScope | null;
}) {
  const { added, removed } = scopeTargetDiff(before, after);
  const notesChanged = (before?.notes ?? "") !== (after?.notes ?? "");
  return (
    <div className="space-y-1 break-words text-xs text-muted-foreground">
      {after === null ? (
        <p>
          <T>Scope removed</T>
        </p>
      ) : before === null ? (
        <p>
          <T>Scope configured</T>
        </p>
      ) : null}
      {removed.length > 0 ? (
        <div>
          <T>Removed targets</T>
          <ul className="text-destructive">
            {removed.map((target) => (
              <li key={target}>− {target}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {added.length > 0 ? (
        <div>
          <T>Added targets</T>
          <ul className="text-foreground">
            {added.map((target) => (
              <li key={target}>+ {target}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {notesChanged ? (
        <div>
          <T>Notes changed</T>
          {before?.notes ? (
            <p className="whitespace-pre-wrap text-destructive">− {before.notes}</p>
          ) : null}
          {after?.notes ? (
            <p className="whitespace-pre-wrap text-foreground">+ {after.notes}</p>
          ) : null}
        </div>
      ) : null}
    </div>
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
