import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { FindingEvidence, FindingId, FindingSummary, ThreadId } from "@t3tools/contracts";
import { FINDING_WORKFLOW_TEMPLATE_IDS } from "@t3tools/shared/securityWorkflows";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useRightPanelStore } from "../../rightPanelStore";
import { readThreadShell } from "../../state/entities";
import {
  findingsDelete,
  findingsDetail,
  findingsMerge,
  findingsStartWorkflow,
  findingsUnmerge,
} from "../../state/findings";
import { useEnvironmentQuery } from "../../state/query";
import { securityWorkflowsEnvironment } from "../../state/securityWorkflows";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { openSecurityWorkflowDialog } from "../securityWorkflows/dialogStore";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";

const runStatusLabels = {
  working: msg({ context: "status of a workflow run" })`Working`,
  completed: msg({ context: "status of a workflow run" })`Completed`,
  failed: msg({ context: "status of a workflow run" })`Failed`,
  stopped: msg({ context: "status of a workflow run" })`Stopped`,
  idle: msg({ context: "status of a workflow run" })`Not started`,
};

export function FindingDetail({
  project,
  id,
  candidates,
  onClose,
  onChanged,
  onOpen,
}: {
  project: EnvironmentProject;
  id: FindingId;
  /** The other findings a duplicate can be chosen from. */
  candidates: ReadonlyArray<FindingSummary>;
  onClose: () => void;
  onChanged: () => void;
  onOpen: (id: FindingId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const environmentId = project.environmentId;
  const atom = findingsDetail({ environmentId, input: { projectId: project.id, id } });
  const result = useAtomValue(atom);
  const refreshDetail = useAtomRefresh(atom);
  const finding = AsyncResult.getOrElse(result, () => null);
  const templates = useEnvironmentQuery(
    securityWorkflowsEnvironment.templates({ environmentId, input: {} }),
  );
  const remove = useAtomCommand(findingsDelete);
  const merge = useAtomCommand(findingsMerge);
  const unmerge = useAtomCommand(findingsUnmerge);
  const canDelete = useAtomValue(findingsDelete.permissionAtom(environmentId));
  const canMerge = useAtomValue(findingsMerge.permissionAtom(environmentId));
  const canUnmerge = useAtomValue(findingsUnmerge.permissionAtom(environmentId));
  const canStartWorkflow = useAtomValue(findingsStartWorkflow.permissionAtom(environmentId));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pending, setPending] = useState(false);
  // Null while the chooser is closed.
  const [chosen, setChosen] = useState<ReadonlySet<FindingId> | null>(null);
  const navigate = useNavigate();
  const newThread = useNewThreadHandler();

  const openThread = (threadId: ThreadId) => {
    onClose();
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
  };
  const openEvidence = async (threadId: ThreadId | null, path: string, line: number) => {
    const existingRef = threadId ? scopeThreadRef(environmentId, threadId) : null;
    if (existingRef !== null && readThreadShell(existingRef) !== null) {
      useRightPanelStore.getState().openFile(existingRef, path, line);
      await navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: existingRef.threadId },
      });
    } else {
      const draft = await newThread({ environmentId, projectId: project.id });
      if (draft !== null)
        useRightPanelStore
          .getState()
          .openFile(scopeThreadRef(environmentId, draft.threadId), path, line);
    }
  };
  const evidenceList = (threadId: ThreadId | null, entries: ReadonlyArray<FindingEvidence>) => (
    <div className="grid gap-3">
      {entries.map((evidence) => (
        <div key={`${evidence.path}:${evidence.startLine}:${evidence.endLine}:${evidence.snippet}`}>
          <Button
            variant="link"
            size="sm"
            onClick={() => void openEvidence(threadId, evidence.path, evidence.startLine)}
          >
            {evidence.path}:{evidence.startLine}–{evidence.endLine}
          </Button>
          <pre className="overflow-auto rounded-md bg-muted p-3 text-xs">{evidence.snippet}</pre>
        </div>
      ))}
    </div>
  );
  const threadLabel = (threadId: ThreadId | null, title: string | null) =>
    threadId !== null && title !== null ? (
      <Button variant="link" size="sm" onClick={() => openThread(threadId)}>
        {title}
      </Button>
    ) : (
      <span className="text-sm text-muted-foreground">
        {threadId === null ? gt`Reported outside a thread` : gt`Thread unavailable`}
      </span>
    );

  const deleteFinding = async () => {
    setPending(true);
    const outcome = await remove({ environmentId, input: { projectId: project.id, id } });
    setPending(false);
    if (outcome._tag === "Success") {
      onChanged();
      onClose();
    }
  };
  const mergeChosen = async () => {
    if (chosen === null || chosen.size === 0) return;
    setPending(true);
    const outcome = await merge({
      environmentId,
      input: { projectId: project.id, id, duplicateIds: [...chosen] },
    });
    setPending(false);
    if (outcome._tag === "Success") {
      setChosen(null);
      refreshDetail();
      onChanged();
    }
  };
  const unmergeDuplicate = async (duplicateId: FindingId) => {
    setPending(true);
    const outcome = await unmerge({
      environmentId,
      input: { projectId: project.id, id: duplicateId },
    });
    setPending(false);
    if (outcome._tag === "Success") {
      refreshDetail();
      onChanged();
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{finding?.title ?? gt`Finding`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {result._tag === "Failure" ? (
            <p role="alert">
              <T>Could not load this finding.</T>
            </p>
          ) : finding === null ? (
            <p>
              <T>Loading details…</T>
            </p>
          ) : (
            <>
              {finding.mergedInto === null ? null : (
                <p className="mb-4 flex flex-wrap items-center gap-2 text-sm" role="status">
                  <T>This report is merged into another finding.</T>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      if (finding.mergedInto !== null) onOpen(finding.mergedInto);
                    }}
                  >
                    <T>Open that finding</T>
                  </Button>
                </p>
              )}
              <p className="whitespace-pre-wrap text-sm">{finding.description}</p>
              {finding.assetIds.length === 0 ? null : (
                <>
                  <h3 className="mt-5 mb-2 text-sm font-semibold">
                    <T>Linked assets</T>
                  </h3>
                  <ul className="grid gap-1 font-mono text-xs text-muted-foreground">
                    {finding.assetIds.map((assetId) => (
                      <li key={assetId} className="break-all">
                        {assetId}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <h3 className="mt-5 mb-2 text-sm font-semibold">
                <T>Evidence</T>
              </h3>
              {evidenceList(finding.threadId, finding.evidence)}
              <h3 className="mt-5 mb-2 text-sm font-semibold">
                <T>Suggested fix</T>
              </h3>
              <p className="whitespace-pre-wrap text-sm">
                {finding.suggestedFix || gt`No fix suggested.`}
              </p>
              <div className="mt-5 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={!canStartWorkflow}
                  onClick={() => {
                    onClose();
                    openSecurityWorkflowDialog(
                      scopeProjectRef(environmentId, project.id),
                      FINDING_WORKFLOW_TEMPLATE_IDS.verify,
                      finding,
                    );
                  }}
                >
                  {gt({ context: "button that starts a workflow to verify a finding" })`Verify`}
                </Button>
                <Button
                  size="sm"
                  disabled={!canStartWorkflow}
                  onClick={() => {
                    onClose();
                    openSecurityWorkflowDialog(
                      scopeProjectRef(environmentId, project.id),
                      FINDING_WORKFLOW_TEMPLATE_IDS.fix,
                      finding,
                    );
                  }}
                >
                  {gt({ context: "button that starts a workflow to fix a finding" })`Fix`}
                </Button>
              </div>
              {finding.workflowRuns.length === 0 ? null : (
                <>
                  <h3 className="mt-5 mb-2 text-sm font-semibold">
                    <T>Workflow runs</T>
                  </h3>
                  <ul className="grid gap-3">
                    {finding.workflowRuns.map((run) => (
                      <li key={run.threadId} className="text-sm">
                        <div className="flex flex-wrap items-center gap-x-2">
                          <span className="font-medium">
                            {templates.data?.find((template) => template.id === run.templateId)
                              ?.name ?? run.templateId}
                          </span>
                          {threadLabel(run.threadId, run.threadTitle)}
                          <span className="text-xs text-muted-foreground">
                            {[
                              run.status === "unavailable" ? null : m(runStatusLabels[run.status]),
                              formatRelativeTimeLabel(run.startedAt),
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </div>
                        {run.commits.length === 0 ? null : (
                          <ul className="mt-1 grid gap-0.5 font-mono text-xs text-muted-foreground">
                            {run.commits.map((commit) => (
                              <li key={commit.sha} className="break-words">
                                {commit.sha.slice(0, 7)} {commit.subject}
                              </li>
                            ))}
                          </ul>
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {finding.duplicates.length === 0 ? null : (
                <>
                  <h3 className="mt-5 mb-2 text-sm font-semibold">
                    <T>Also reported by</T>
                  </h3>
                  <ul className="grid gap-4">
                    {finding.duplicates.map((duplicate) => (
                      <li key={duplicate.id}>
                        <div className="flex flex-wrap items-center gap-x-2">
                          {threadLabel(duplicate.threadId, duplicate.threadTitle)}
                          <span className="text-xs text-muted-foreground">
                            {duplicate.severity} · {formatRelativeTimeLabel(duplicate.createdAt)}
                          </span>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={!canUnmerge || pending}
                            onClick={() => void unmergeDuplicate(duplicate.id)}
                          >
                            <T>Unmerge</T>
                          </Button>
                        </div>
                        <p className="mb-2 break-words text-sm">{duplicate.title}</p>
                        {evidenceList(duplicate.threadId, duplicate.evidence)}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {chosen === null ? null : (
                <fieldset className="mt-5 grid gap-2">
                  <legend className="mb-2 text-sm font-semibold">
                    <T>Choose the duplicates of this finding</T>
                  </legend>
                  {candidates.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      <T>No other findings on this page.</T>
                    </p>
                  ) : (
                    candidates.map((candidate) => (
                      <label key={candidate.id} className="flex items-start gap-2 text-sm">
                        <Checkbox
                          checked={chosen.has(candidate.id)}
                          onCheckedChange={(checked) => {
                            const next = new Set(chosen);
                            if (checked) next.add(candidate.id);
                            else next.delete(candidate.id);
                            setChosen(next);
                          }}
                        />
                        <span className="break-words">
                          {candidate.title}
                          <span className="text-muted-foreground"> · {candidate.severity}</span>
                        </span>
                      </label>
                    ))
                  )}
                </fieldset>
              )}
              <div className="mt-5 flex flex-wrap gap-2">
                {finding.mergedInto !== null ? null : chosen === null ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!canMerge || pending}
                    onClick={() => setChosen(new Set())}
                  >
                    <T>Merge duplicates</T>
                  </Button>
                ) : (
                  <>
                    <Button
                      size="sm"
                      disabled={!canMerge || pending || chosen.size === 0}
                      onClick={() => void mergeChosen()}
                    >
                      <T>Merge selected</T>
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setChosen(null)}>
                      <T>Cancel</T>
                    </Button>
                  </>
                )}
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={!canDelete || pending}
                  onClick={() => (confirmDelete ? void deleteFinding() : setConfirmDelete(true))}
                >
                  {confirmDelete ? gt`Confirm deletion` : gt`Delete finding`}
                </Button>
                {confirmDelete ? (
                  <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
                    <T>Cancel</T>
                  </Button>
                ) : null}
              </div>
            </>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
