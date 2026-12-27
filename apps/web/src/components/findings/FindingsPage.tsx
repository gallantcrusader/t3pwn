import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  FindingSeverity,
  FindingStatus,
  type FindingId,
  type FindingSummary,
} from "@t3tools/contracts/finding";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages, plural, part } from "gt-react";
import { useState } from "react";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { findingsList, findingsUpdateStatus } from "../../state/findings";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { FindingDetail } from "./FindingDetail";
import type { FindingsTarget } from "./findingsSearch.logic";

const statusLabels = {
  open: msg({ context: "finding status" })`Open`,
  confirmed: msg({ context: "finding status" })`Confirmed`,
  fixed: msg({ context: "finding status" })`Fixed`,
  "false-positive": msg`False positive`,
  "wont-fix": msg`Won’t fix`,
};

const projectKeyOf = (project: EnvironmentProject) =>
  scopedProjectKey({ environmentId: project.environmentId, projectId: project.id });

export function FindingsPage({ environmentId, projectId, findingId }: FindingsTarget) {
  const gt = useGT();
  const projects = useProjects();
  const { environments } = useEnvironments();
  const [projectKey, setProjectKey] = useState<string | null>(
    environmentId !== undefined && projectId !== undefined
      ? scopedProjectKey({ environmentId, projectId })
      : null,
  );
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
        <h1 className="text-xl font-semibold">
          <T>Findings</T>
        </h1>
        <div className="max-w-lg">
          <Select value={project ? projectKeyOf(project) : null} onValueChange={setProjectKey}>
            <SelectTrigger aria-label={gt`Project`}>
              <SelectValue>{project ? projectLabel(project) : gt`Choose a project`}</SelectValue>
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
          <ProjectFindings
            key={projectKeyOf(project)}
            project={project}
            initialFindingId={
              project.environmentId === environmentId && project.id === projectId
                ? (findingId ?? null)
                : null
            }
          />
        ) : (
          <p className="text-muted-foreground">
            <T>Add a project to review its findings.</T>
          </p>
        )}
      </WorkspacePageContainer>
    </div>
  );
}

function AssetFindingTree({
  findings,
  card,
}: {
  readonly findings: ReadonlyArray<FindingSummary>;
  readonly card: (finding: FindingSummary) => React.ReactNode;
}) {
  const grouped = new Map<string, FindingSummary[]>();
  const unlinked: FindingSummary[] = [];
  for (const finding of findings) {
    if (finding.assetIds.length === 0) {
      unlinked.push(finding);
      continue;
    }
    for (const assetId of finding.assetIds) {
      const entries = grouped.get(assetId) ?? [];
      entries.push(finding);
      grouped.set(assetId, entries);
    }
  }
  return (
    <div className="grid gap-5">
      {[...grouped.entries()].map(([assetId, entries]) => (
        <section key={assetId}>
          <h2 className="mb-2 font-mono text-xs text-muted-foreground">{assetId}</h2>
          <div className="grid gap-3">{entries.map(card)}</div>
        </section>
      ))}
      {unlinked.length === 0 ? null : (
        <section>
          <h2 className="mb-2 text-sm font-semibold">
            <T>Unlinked reports</T>
          </h2>
          <div className="grid gap-3">{unlinked.map(card)}</div>
        </section>
      )}
    </div>
  );
}

function ProjectFindings({
  project,
  initialFindingId,
}: {
  project: EnvironmentProject;
  initialFindingId: FindingId | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const [mode, setMode] = useState<"queue" | "board" | "assets">("queue");
  const [severity, setSeverity] = useState<FindingSeverity | "all">("all");
  const [status, setStatus] = useState<FindingStatus | "all">("all");
  const [cursor, setCursor] = useState(0);
  const [selected, setSelected] = useState<FindingId | null>(initialFindingId);
  const [pending, setPending] = useState(false);
  const atom = findingsList({
    environmentId: project.environmentId,
    input: {
      projectId: project.id,
      cursor,
      severity: severity === "all" ? undefined : severity,
      status: status === "all" ? undefined : status,
    },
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
          {finding.severity} · {m(statusLabels[finding.status])}
        </span>
        <h3 className="mt-1 break-words text-sm font-medium">{finding.title}</h3>
        {finding.duplicateCount > 0 ? (
          <span className="mt-1 block text-xs text-muted-foreground">
            {gt`${plural({ count: finding.duplicateCount }, { one: part`Also reported ${{ count: finding.duplicateCount }} more time`, other: part`Also reported ${{ count: finding.duplicateCount }} more times` })}`}
          </span>
        ) : null}
      </button>
      <div className="mt-3">
        <Select
          value={finding.status}
          disabled={!canUpdate || pending}
          onValueChange={(status) => {
            if (status !== null) void changeStatus(finding.id, status);
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Move ${{ title: finding.title }} to status`}>
            <SelectValue>{m(statusLabels[finding.status])}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {FindingStatus.literals.map((status) => (
              <SelectItem key={status} value={status}>
                {m(statusLabels[status])}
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
          <T>Queue</T>
        </Button>
        <Button variant={mode === "board" ? "secondary" : "ghost"} onClick={() => setMode("board")}>
          <T>Board</T>
        </Button>
        <Button
          variant={mode === "assets" ? "secondary" : "ghost"}
          onClick={() => setMode("assets")}
        >
          <T>Assets</T>
        </Button>
        <Button variant="outline" onClick={refresh} disabled={result.waiting}>
          <T>Refresh</T>
        </Button>
        <Select
          value={severity}
          onValueChange={(value) => {
            setSeverity((value ?? "all") as FindingSeverity | "all");
            setCursor(0);
          }}
        >
          <SelectTrigger aria-label={gt`Severity`} className="w-36">
            <SelectValue>{severity === "all" ? gt`All severities` : severity}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="all">{gt`All severities`}</SelectItem>
            {FindingSeverity.literals.map((value) => (
              <SelectItem key={value} value={value}>
                {value}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Select
          value={status}
          onValueChange={(value) => {
            setStatus((value ?? "all") as FindingStatus | "all");
            setCursor(0);
          }}
        >
          <SelectTrigger aria-label={gt`Status`} className="w-36">
            <SelectValue>
              {status === "all" ? gt`All statuses` : m(statusLabels[status])}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="all">{gt`All statuses`}</SelectItem>
            {FindingStatus.literals.map((value) => (
              <SelectItem key={value} value={value}>
                {m(statusLabels[value])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      {result._tag === "Failure" ? (
        <p role="alert">
          <T>Could not load findings. Check this environment’s connection and try Refresh.</T>
        </p>
      ) : null}
      {data === null ? (
        <p>
          <T>Loading findings…</T>
        </p>
      ) : data.findings.length === 0 ? (
        <p className="text-muted-foreground">
          <T>No findings on this page. Agents can record findings with report_finding.</T>
        </p>
      ) : mode === "queue" ? (
        <div className="grid gap-3">{data.findings.map(card)}</div>
      ) : mode === "assets" ? (
        <AssetFindingTree findings={data.findings} card={card} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-5">
          {FindingStatus.literals.map((status) => (
            <section
              key={status}
              aria-label={m(statusLabels[status])}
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
                {m(statusLabels[status])} (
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
          <T>Previous</T>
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
          <T>Next</T>
        </Button>
      </div>
      {selected !== null ? (
        <FindingDetail
          key={selected}
          project={project}
          id={selected}
          candidates={(data?.findings ?? []).filter((finding) => finding.id !== selected)}
          onClose={() => setSelected(null)}
          onChanged={refresh}
          onOpen={setSelected}
        />
      ) : null}
    </>
  );
}
