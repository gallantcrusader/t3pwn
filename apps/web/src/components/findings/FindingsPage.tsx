import { Dialog, DialogPopup, DialogHeader, DialogTitle, DialogPanel } from "../ui/dialog";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef, scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { FindingStatus, type FindingId, type FindingSummary } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useRightPanelStore } from "../../rightPanelStore";
import { readThreadShell, useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import {
  findingsDelete,
  findingsDetail,
  findingsList,
  findingsUpdateStatus,
} from "../../state/findings";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { WorkspacePageContainer } from "../WorkspacePageContainer";

const statusLabels = {
  open: "Open",
  confirmed: "Confirmed",
  fixed: "Fixed",
  "false-positive": "False positive",
  "wont-fix": "Won’t fix",
};

const projectKeyOf = (project: EnvironmentProject) =>
  scopedProjectKey({ environmentId: project.environmentId, projectId: project.id });

export function FindingsPage() {
  const projects = useProjects();
  const { environments } = useEnvironments();
  const [projectKey, setProjectKey] = useState<string | null>(null);
  const project =
    projects.find((candidate) => projectKeyOf(candidate) === projectKey) ?? projects[0];
  const projectLabel = (candidate: EnvironmentProject) => {
    const environment =
      environments.length > 1
        ? environments.find((entry) => entry.environmentId === candidate.environmentId)
        : undefined;
    return [candidate.title, candidate.workspaceRoot, environment?.label]
      .filter((part) => part !== undefined)
      .join(" · ");
  };
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <WorkspacePageContainer width="expanded">
        <h1 className="text-xl font-semibold">Findings</h1>
        <div className="max-w-lg">
          <Select value={project ? projectKeyOf(project) : null} onValueChange={setProjectKey}>
            <SelectTrigger aria-label="Project">
              <SelectValue>{project ? projectLabel(project) : "Choose a project"}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {projects.map((candidate) => (
                <SelectItem key={projectKeyOf(candidate)} value={projectKeyOf(candidate)}>
                  {projectLabel(candidate)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        {project ? (
          <ProjectFindings key={projectKeyOf(project)} project={project} />
        ) : (
          <p className="text-muted-foreground">Add a project to review its findings.</p>
        )}
      </WorkspacePageContainer>
    </div>
  );
}

function ProjectFindings({ project }: { project: EnvironmentProject }) {
  const [mode, setMode] = useState<"queue" | "board">("queue");
  const [cursor, setCursor] = useState(0);
  const [selected, setSelected] = useState<FindingId | null>(null);
  const [pending, setPending] = useState(false);
  const atom = findingsList({
    environmentId: project.environmentId,
    input: { projectId: project.id, cursor },
  });
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const canUpdate = useAtomValue(findingsUpdateStatus.permissionAtom(project.environmentId));
  const update = useAtomCommand(findingsUpdateStatus);
  const data = AsyncResult.getOrElse(result, () => null);

  const changeStatus = async (id: FindingId, status: FindingStatus) => {
    setPending(true);
    const outcome = await update({
      environmentId: project.environmentId,
      input: { projectId: project.id, id, status },
    });
    setPending(false);
    if (outcome._tag === "Success") refresh();
  };
  const card = (finding: FindingSummary) => (
    <article
      key={finding.id}
      draggable={canUpdate && !pending}
      onDragStart={(event) => {
        event.dataTransfer.setData("application/x-t3-finding", finding.id);
        event.dataTransfer.effectAllowed = "move";
      }}
      className="rounded-lg border bg-card p-3"
    >
      <button type="button" className="w-full text-left" onClick={() => setSelected(finding.id)}>
        <span className="text-xs font-medium uppercase text-muted-foreground">
          {finding.severity} · {statusLabels[finding.status]}
        </span>
        <h3 className="mt-1 break-words text-sm font-medium">{finding.title}</h3>
      </button>
      <div className="mt-3">
        <Select
          value={finding.status}
          disabled={!canUpdate || pending}
          onValueChange={(status) => {
            if (status !== null) void changeStatus(finding.id, status);
          }}
        >
          <SelectTrigger size="sm" aria-label={`Move ${finding.title} to status`}>
            <SelectValue>{statusLabels[finding.status]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {FindingStatus.literals.map((status) => (
              <SelectItem key={status} value={status}>
                {statusLabels[status]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
    </article>
  );

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button variant={mode === "queue" ? "secondary" : "ghost"} onClick={() => setMode("queue")}>
          Queue
        </Button>
        <Button variant={mode === "board" ? "secondary" : "ghost"} onClick={() => setMode("board")}>
          Board
        </Button>
        <Button variant="outline" onClick={refresh} disabled={result.waiting}>
          Refresh
        </Button>
      </div>
      {result._tag === "Failure" ? (
        <p role="alert">
          Could not load findings. Check this environment’s connection and try Refresh.
        </p>
      ) : null}
      {data === null ? (
        <p>Loading findings…</p>
      ) : data.findings.length === 0 ? (
        <p className="text-muted-foreground">
          No findings on this page. Agents can record findings with report_finding.
        </p>
      ) : mode === "queue" ? (
        <div className="grid gap-3">{data.findings.map(card)}</div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-5">
          {FindingStatus.literals.map((status) => (
            <section
              key={status}
              aria-label={statusLabels[status]}
              className="min-h-40"
              onDragOver={(event) => {
                if (
                  canUpdate &&
                  !pending &&
                  event.dataTransfer.types.includes("application/x-t3-finding")
                )
                  event.preventDefault();
              }}
              onDrop={(event) => {
                event.preventDefault();
                const id = event.dataTransfer.getData("application/x-t3-finding");
                const finding = data.findings.find((candidate) => candidate.id === id);
                if (finding && canUpdate && !pending && finding.status !== status)
                  void changeStatus(finding.id, status);
              }}
            >
              <h2 className="mb-3 text-sm font-semibold">
                {statusLabels[status]} (
                {data.findings.filter((finding) => finding.status === status).length})
              </h2>
              <div className="grid gap-3">
                {data.findings.filter((finding) => finding.status === status).map(card)}
              </div>
            </section>
          ))}
        </div>
      )}
      <div className="flex items-center gap-3">
        <Button
          variant="outline"
          disabled={cursor === 0 || result.waiting}
          onClick={() => {
            setSelected(null);
            setCursor(Math.max(0, cursor - 100));
          }}
        >
          Previous
        </Button>
        <span className="text-xs text-muted-foreground">
          {data
            ? `${cursor + (data.findings.length > 0 ? 1 : 0)}–${cursor + data.findings.length}`
            : ""}
        </span>
        <Button
          variant="outline"
          disabled={data?.nextCursor == null || result.waiting}
          onClick={() => {
            if (data?.nextCursor != null) {
              setSelected(null);
              setCursor(data.nextCursor);
            }
          }}
        >
          Next
        </Button>
      </div>
      {selected !== null ? (
        <FindingDetail
          key={selected}
          project={project}
          id={selected}
          onClose={() => setSelected(null)}
          onChanged={refresh}
        />
      ) : null}
    </>
  );
}

function FindingDetail({
  project,
  id,
  onClose,
  onChanged,
}: {
  project: EnvironmentProject;
  id: FindingId;
  onClose: () => void;
  onChanged: () => void;
}) {
  const result = useAtomValue(
    findingsDetail({ environmentId: project.environmentId, input: { projectId: project.id, id } }),
  );
  const finding = AsyncResult.getOrElse(result, () => null);
  const remove = useAtomCommand(findingsDelete);
  const canDelete = useAtomValue(findingsDelete.permissionAtom(project.environmentId));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pending, setPending] = useState(false);
  const navigate = useNavigate();
  const newThread = useNewThreadHandler();
  const openEvidence = async (path: string, line: number) => {
    const existingRef = finding?.threadId
      ? scopeThreadRef(project.environmentId, finding.threadId)
      : null;
    if (existingRef !== null && readThreadShell(existingRef) !== null) {
      useRightPanelStore.getState().openFile(existingRef, path, line);
      await navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: project.environmentId, threadId: existingRef.threadId },
      });
    } else {
      const draft = await newThread({
        environmentId: project.environmentId,
        projectId: project.id,
      });
      if (draft !== null)
        useRightPanelStore
          .getState()
          .openFile(scopeThreadRef(project.environmentId, draft.threadId), path, line);
    }
  };
  const deleteFinding = async () => {
    setPending(true);
    const outcome = await remove({
      environmentId: project.environmentId,
      input: { projectId: project.id, id },
    });
    setPending(false);
    if (outcome._tag === "Success") {
      onChanged();
      onClose();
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
          <DialogTitle>{finding?.title ?? "Finding"}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {result._tag === "Failure" ? (
            <p role="alert">Could not load this finding.</p>
          ) : finding === null ? (
            <p>Loading details…</p>
          ) : (
            <>
              <p className="whitespace-pre-wrap text-sm">{finding.description}</p>
              <h3 className="mt-5 mb-2 text-sm font-semibold">Evidence</h3>
              <div className="grid gap-3">
                {finding.evidence.map((evidence) => (
                  <div
                    key={`${evidence.path}:${evidence.startLine}:${evidence.endLine}:${evidence.snippet}`}
                  >
                    <Button
                      variant="link"
                      size="sm"
                      onClick={() => void openEvidence(evidence.path, evidence.startLine)}
                    >
                      {evidence.path}:{evidence.startLine}–{evidence.endLine}
                    </Button>
                    <pre className="overflow-auto rounded-md bg-muted p-3 text-xs">
                      {evidence.snippet}
                    </pre>
                  </div>
                ))}
              </div>
              <h3 className="mt-5 mb-2 text-sm font-semibold">Suggested fix</h3>
              <p className="whitespace-pre-wrap text-sm">
                {finding.suggestedFix || "No fix suggested."}
              </p>
              <div className="mt-5 flex gap-2">
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={!canDelete || pending}
                  onClick={() => (confirmDelete ? void deleteFinding() : setConfirmDelete(true))}
                >
                  {confirmDelete ? "Confirm deletion" : "Delete finding"}
                </Button>
                {confirmDelete ? (
                  <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
                    Cancel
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
