import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type {
  FindingEvidence,
  FindingId,
  FindingSummary,
  FindingTrafficBinding,
} from "@t3tools/contracts/finding";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { TrafficExchangeId } from "@t3tools/contracts/traffic";
import { FINDING_WORKFLOW_TEMPLATE_IDS } from "@t3tools/shared/securityWorkflows";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useRightPanelStore } from "../../rightPanelStore";
import { readThreadShell } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import {
  findingsDelete,
  findingsDetail,
  findingsMerge,
  findingsStartWorkflow,
  findingsUnmerge,
} from "../../state/findings";
import { useEnvironmentQuery } from "../../state/query";
import { findingRetestStart, findingRetests } from "../../state/findingDelivery";
import { securityWorkflowsEnvironment } from "../../state/securityWorkflows";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { openSecurityWorkflowDialog } from "../securityWorkflows/dialogStore";
import { findingTrafficBind, findingTrafficRemove, trafficList } from "../../state/traffic";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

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
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const settings = useEnvironmentSettings(environmentId);
  const retestModels = providers
    .filter((provider) => provider.availability !== "unavailable")
    .flatMap((provider) =>
      provider.models.map((model) => ({
        value: `${provider.instanceId}/${model.slug}`,
        label: `${provider.displayName ?? provider.driver} · ${model.name}`,
        selection: { instanceId: provider.instanceId, model: model.slug } as ModelSelection,
      })),
    );
  const defaultRetestModel = project.defaultModelSelection ?? settings.defaultModelSelection;
  const [retestModelKey, setRetestModelKey] = useState(
    defaultRetestModel ? `${defaultRetestModel.instanceId}/${defaultRetestModel.model}` : "",
  );
  const retestModel =
    retestModels.find((model) => model.value === retestModelKey) ?? retestModels[0];
  const retestsAtom = findingRetests({
    environmentId,
    input: { projectId: project.id, findingId: id },
  });
  const retests = AsyncResult.getOrElse(useAtomValue(retestsAtom), () => null);
  const refreshRetests = useAtomRefresh(retestsAtom);
  const startRetest = useAtomCommand(findingRetestStart);
  const canRetest = useAtomValue(findingRetestStart.permissionAtom(environmentId));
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
  const evidenceList = (
    threadId: ThreadId | null,
    entries: ReadonlyArray<FindingEvidence>,
    bindings: ReadonlyArray<FindingTrafficBinding> = [],
  ) => (
    <div className="grid gap-3">
      {entries.map((evidence, index) => {
        const key = `${index}:${evidence.kind}`;
        switch (evidence.kind) {
          case "source":
            return (
              <div key={key}>
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => void openEvidence(threadId, evidence.path, evidence.startLine)}
                >
                  {evidence.path}:{evidence.startLine}–{evidence.endLine}
                </Button>
                <pre className="overflow-auto rounded-md bg-muted p-3 text-xs">
                  {evidence.snippet}
                </pre>
              </div>
            );
          case "command":
            return (
              <div key={key} className="grid gap-1">
                <pre className="overflow-auto rounded-md bg-muted p-3 text-xs">
                  $ {evidence.command}
                </pre>
                <pre className="overflow-auto rounded-md bg-muted p-3 text-xs">
                  {evidence.output}
                </pre>
                {evidence.note ? (
                  <p className="text-xs text-muted-foreground">{evidence.note}</p>
                ) : null}
              </div>
            );
          case "text":
            return (
              <div key={key} className="grid gap-1">
                <pre className="overflow-auto rounded-md bg-muted p-3 text-xs">{evidence.text}</pre>
                {evidence.note ? (
                  <p className="text-xs text-muted-foreground">{evidence.note}</p>
                ) : null}
              </div>
            );
          case "http": {
            const snapshot = bindings.find(
              (binding) => binding.snapshotId === evidence.snapshotId,
            )?.snapshot;
            return (
              <div key={key} className="grid gap-1">
                <p className="font-mono text-xs">
                  {snapshot === undefined
                    ? evidence.snapshotId
                    : `${snapshot.method} ${snapshot.url} · ${snapshot.status}`}
                </p>
                {snapshot === undefined ? null : (
                  <>
                    <pre className="overflow-auto rounded-md bg-muted p-3 text-xs">
                      {snapshot.reqHead}
                    </pre>
                    <pre className="overflow-auto rounded-md bg-muted p-3 text-xs">
                      {snapshot.respHead}
                    </pre>
                    <p className="text-xs text-muted-foreground">
                      {gt`${snapshot.reqLen} B up / ${snapshot.respLen} B down · captured ${formatRelativeTimeLabel(snapshot.createdAt, m)}`}
                    </p>
                  </>
                )}
                {evidence.note ? (
                  <p className="text-xs text-muted-foreground">{evidence.note}</p>
                ) : null}
              </div>
            );
          }
        }
      })}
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
              {evidenceList(finding.threadId, finding.evidence, finding.trafficBindings)}
              <TrafficEvidenceSection
                environmentId={environmentId}
                projectId={project.id}
                findingId={id}
                bindings={finding.trafficBindings}
                onChanged={() => {
                  refreshDetail();
                  onChanged();
                }}
              />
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
                              formatRelativeTimeLabel(run.startedAt, m),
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
                            {duplicate.severity} · {formatRelativeTimeLabel(duplicate.createdAt, m)}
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
              <section className="mt-5 rounded border p-3">
                <h3 className="text-sm font-semibold">
                  <T>Retest</T>
                </h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  {retests === null || retests.retests.length === 0
                    ? gt`No retest has run for this finding.`
                    : gt`Latest retest: ${retests.retests[0]?.status ?? "unknown"} · ${retests.retests[0]?.verdict ?? "no verdict"}`}
                </p>
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <Select
                    value={retestModelKey}
                    onValueChange={(value) => {
                      if (value !== null) setRetestModelKey(value);
                    }}
                  >
                    <SelectTrigger aria-label={gt`Retest model`} className="w-56">
                      <SelectValue>{retestModel?.label ?? gt`No model available`}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {retestModels.map((model) => (
                        <SelectItem key={model.value} value={model.value}>
                          {model.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={
                      !canRetest ||
                      pending ||
                      retestModel === undefined ||
                      finding.mergedInto !== null
                    }
                    onClick={() => {
                      if (retestModel === undefined) return;
                      setPending(true);
                      void startRetest({
                        environmentId,
                        input: {
                          projectId: project.id,
                          findingId: id,
                          modelSelection: retestModel.selection,
                          runtimeMode: "full-access",
                          interactionMode: "default",
                        },
                      }).then(() => {
                        setPending(false);
                        refreshRetests();
                      });
                    }}
                  >
                    <T>Start retest</T>
                  </Button>
                </div>
              </section>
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

/**
 * Binds captured exchanges to a finding. The exchange is frozen into an immutable snapshot, so
 * deleting traffic later keeps the evidence and its `.http`-style heads intact.
 */
function TrafficEvidenceSection({
  environmentId,
  projectId,
  findingId,
  bindings,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly findingId: FindingId;
  readonly bindings: ReadonlyArray<FindingTrafficBinding>;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [chooserOpen, setChooserOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<TrafficExchangeId | null>(null);
  const [pending, setPending] = useState(false);
  const listAtom = trafficList({
    environmentId,
    input: { query: query.trim().length > 0 ? query.trim() : undefined, limit: 50 },
  });
  const list = AsyncResult.getOrElse(useAtomValue(listAtom), () => null);
  const bind = useAtomCommand(findingTrafficBind);
  const remove = useAtomCommand(findingTrafficRemove);
  const canBind = useAtomValue(findingTrafficBind.permissionAtom(environmentId));
  const canRemove = useAtomValue(findingTrafficRemove.permissionAtom(environmentId));

  const bindChosen = async () => {
    if (chosen === null) return;
    setPending(true);
    const outcome = await bind({
      environmentId,
      input: {
        projectId,
        id: findingId,
        exchangeId: chosen,
        role: "supporting",
      },
    });
    setPending(false);
    if (outcome._tag === "Success") {
      setChosen(null);
      setChooserOpen(false);
      onChanged();
    }
  };
  const removeBinding = async (bindingId: string) => {
    setPending(true);
    const outcome = await remove({
      environmentId,
      input: { projectId, id: findingId, bindingId },
    });
    setPending(false);
    if (outcome._tag === "Success") onChanged();
  };

  return (
    <section className="mt-5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">
          <T>Captured traffic</T>
        </h3>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!canBind || pending}
          onClick={() => setChooserOpen((open) => !open)}
        >
          {chooserOpen ? gt`Close chooser` : gt`Bind traffic`}
        </Button>
      </div>
      {bindings.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>No captured request or response is bound to this finding.</T>
        </p>
      ) : (
        <ul className="grid gap-2">
          {bindings.map((binding) => (
            <li key={binding.id} className="rounded-md border p-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs">
                  {binding.snapshot.method} {binding.snapshot.url} · {binding.snapshot.status}
                </span>
                <span className="text-xs text-muted-foreground">{binding.role}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!canRemove || pending}
                  onClick={() => void removeBinding(binding.id)}
                >
                  <T>Remove</T>
                </Button>
                <a
                  className="text-xs underline text-muted-foreground"
                  download={`${binding.snapshot.id}.http`}
                  href={`data:message/http;charset=utf-8,${encodeURIComponent(
                    `${binding.snapshot.reqHead}${binding.snapshot.reqBodyPreview}\n\n${binding.snapshot.respHead}${binding.snapshot.respBodyPreview}`,
                  )}`}
                >
                  <T>Download .http</T>
                </a>
              </div>
              <p className="text-xs text-muted-foreground">
                {gt`${binding.snapshot.reqLen} B up / ${binding.snapshot.respLen} B down · captured ${formatRelativeTimeLabel(binding.snapshot.createdAt, m)}`}
              </p>
              <pre className="mt-1 max-h-40 overflow-auto rounded bg-muted/40 p-2 text-xs">
                {binding.snapshot.reqHead}
              </pre>
            </li>
          ))}
        </ul>
      )}
      {chooserOpen ? (
        <div className="mt-3 grid gap-2 rounded-md border p-2">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={gt`Search captured traffic`}
          />
          {list === null ? (
            <p className="text-xs text-muted-foreground">
              <T>Loading traffic…</T>
            </p>
          ) : list.exchanges.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No captured traffic matches.</T>
            </p>
          ) : (
            <ul className="grid max-h-64 gap-1 overflow-auto">
              {list.exchanges.map((exchange) => (
                <li key={exchange.id}>
                  <button
                    type="button"
                    className={`w-full rounded px-2 py-1 text-left text-xs ${
                      chosen === exchange.id ? "bg-secondary" : "hover:bg-muted/40"
                    }`}
                    onClick={() => setChosen(exchange.id)}
                  >
                    <span className="font-mono">{exchange.method}</span> {exchange.url}{" "}
                    <span className="text-muted-foreground">· {exchange.status}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <Button
            type="button"
            size="sm"
            disabled={chosen === null || pending}
            onClick={() => void bindChosen()}
          >
            <T>Bind selected exchange</T>
          </Button>
        </div>
      ) : null}
    </section>
  );
}
