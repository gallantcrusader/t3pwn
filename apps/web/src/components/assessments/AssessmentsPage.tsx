import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AssessmentId, type AssessmentTarget } from "@t3tools/contracts/assessment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import {
  assessmentTargets,
  assessmentTargetsAdd,
  assessmentsCoverage,
  assessmentsCreate,
  assessmentsList,
  assessmentsOverview,
  assessmentsTrafficCapture,
  assessmentDelete,
} from "../../state/assessments";
import { useAtomCommand } from "../../state/use-atom-command";
import { AssessmentExplorationPanel } from "./AssessmentExplorationPanel";
import { AssessmentActions, AssessmentOperationsPanel } from "./AssessmentOperationsPanel";
import { AssessmentSchedules } from "./AssessmentSchedules";
import { AssessmentTriggers } from "./AssessmentTriggers";
import { ManageTemplatesDialog, StartFromTemplateDialog } from "./AssessmentTemplateDialogs";
import { confirmDestructive } from "./assessmentFields";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ToggleGroup, Toggle } from "../ui/toggle-group";
import { WorkspacePageContainer } from "../WorkspacePageContainer";

const projectKeyOf = (project: EnvironmentProject) =>
  scopedProjectKey({ environmentId: project.environmentId, projectId: project.id });

export function AssessmentsPage() {
  const projects = useProjects();
  const { environments } = useEnvironments();
  const [projectKey, setProjectKey] = useState<string | null>(null);
  const project =
    projects.find((candidate) => projectKeyOf(candidate) === projectKey) ?? projects[0];
  if (project === undefined) {
    return (
      <WorkspacePageContainer width="expanded">
        <h1 className="text-xl font-semibold">
          <T>Assessments</T>
        </h1>
        <p className="text-muted-foreground">
          <T>Choose a project to inspect its assessments.</T>
        </p>
      </WorkspacePageContainer>
    );
  }
  const projectLabel = (candidate: EnvironmentProject) => {
    const environment = environments.find(
      (entry) => entry.environmentId === candidate.environmentId,
    );
    return [candidate.title, candidate.workspaceRoot, environment?.label]
      .filter((part) => part !== undefined)
      .join(" · ");
  };
  return (
    <AssessmentsList
      project={project}
      projects={projects}
      projectLabel={projectLabel}
      setProjectKey={setProjectKey}
    />
  );
}

function AssessmentsList({
  project,
  projects,
  projectLabel,
  setProjectKey,
}: {
  readonly project: EnvironmentProject;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly projectLabel: (project: EnvironmentProject) => string;
  readonly setProjectKey: (key: string) => void;
}) {
  const gt = useGT();
  const [selected, setSelected] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [pending, setPending] = useState(false);
  const [archived, setArchived] = useState(false);
  const [dialog, setDialog] = useState<"start" | "templates" | null>(null);
  const canCreate = useAtomValue(assessmentsCreate.permissionAtom(project.environmentId));
  const listAtom = assessmentsList({
    environmentId: project.environmentId,
    input: { projectId: project.id, archived },
  });
  const refresh = useAtomRefresh(listAtom);
  const result = useAtomValue(listAtom);
  const data = AsyncResult.getOrElse(result, () => null);
  const create = useAtomCommand(assessmentsCreate);
  const createAssessment = async () => {
    if (title.trim().length === 0) return;
    setPending(true);
    const outcome = await create({
      environmentId: project.environmentId,
      input: { projectId: project.id, title: title.trim(), goal: goal.trim() },
    });
    setPending(false);
    if (outcome._tag === "Success") {
      setTitle("");
      setGoal("");
      setSelected(outcome.value.id);
      refresh();
    }
  };
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <WorkspacePageContainer width="expanded">
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-xl font-semibold">
              <T>Assessments</T>
            </h1>
            <Select
              value={projectKeyOf(project)}
              onValueChange={(value) => {
                if (value !== null) setProjectKey(value);
              }}
            >
              <SelectTrigger aria-label={gt`Project`}>
                <SelectValue>{projectLabel(project)}</SelectValue>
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ToggleGroup
              aria-label={gt`Which assessments to show`}
              value={[archived ? "archived" : "active"]}
              onValueChange={(values) => {
                if (values[0] === undefined) return;
                setArchived(values[0] === "archived");
                setSelected(null);
              }}
            >
              <Toggle value="active">
                <T context="filter, assessments that are not archived">Active</T>
              </Toggle>
              <Toggle value="archived">
                <T context="filter, archived assessments">Archived</T>
              </Toggle>
            </ToggleGroup>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setDialog("templates")}>
                <T>Templates</T>
              </Button>
              <Button disabled={!canCreate} onClick={() => setDialog("start")}>
                <T>New from template</T>
              </Button>
            </div>
          </div>
          {archived ? null : (
            <>
              <AssessmentSchedules project={project} onRan={refresh} />
              <AssessmentTriggers project={project} />
              <div className="grid gap-2 rounded-lg border p-3">
                <Input
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder={gt`Assessment title`}
                />
                <Input
                  value={goal}
                  onChange={(event) => setGoal(event.target.value)}
                  placeholder={gt`Goal for this assessment`}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending || !canCreate || title.trim().length === 0}
                  onClick={() => void createAssessment()}
                >
                  <T>Create assessment</T>
                </Button>
              </div>
            </>
          )}
          {result._tag === "Failure" ? (
            <p className="text-error">
              <T>Could not load assessments.</T>
            </p>
          ) : data === null ? (
            <p className="text-muted-foreground">
              <T>Loading assessments…</T>
            </p>
          ) : data.assessments.length === 0 ? (
            <p className="text-muted-foreground">
              {archived ? gt`No archived assessments.` : gt`No assessments yet.`}
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {data.assessments.map((assessment) => (
                <button
                  key={assessment.id}
                  type="button"
                  className="rounded-lg border p-3 text-left"
                  onClick={() => setSelected(assessment.id)}
                >
                  <span className="text-xs uppercase text-muted-foreground">
                    {assessment.status}
                  </span>
                  <span className="block font-medium">{assessment.title}</span>
                  <span className="line-clamp-2 text-sm text-muted-foreground">
                    {assessment.goal}
                  </span>
                  {assessment.tags === undefined || assessment.tags.length === 0 ? null : (
                    <span className="mt-2 flex flex-wrap gap-1">
                      {assessment.tags.map((tag) => (
                        <Badge key={tag} variant="secondary">
                          {tag}
                        </Badge>
                      ))}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
          {selected !== null ? (
            <AssessmentOverviewPanel
              project={project}
              environmentId={project.environmentId}
              assessmentId={selected}
              onChanged={refresh}
              onDeleted={() => setSelected(null)}
              onInherited={setSelected}
            />
          ) : null}
          {dialog === "start" ? (
            <StartFromTemplateDialog
              project={project}
              onClose={() => setDialog(null)}
              onCreated={(id) => {
                setDialog(null);
                setArchived(false);
                setSelected(id);
                refresh();
              }}
            />
          ) : dialog === "templates" ? (
            <ManageTemplatesDialog project={project} onClose={() => setDialog(null)} />
          ) : null}
        </div>
      </WorkspacePageContainer>
    </div>
  );
}

function AssessmentOverviewPanel({
  project,
  environmentId,
  assessmentId,
  onChanged,
  onDeleted,
  onInherited,
}: {
  readonly project: EnvironmentProject;
  readonly environmentId: EnvironmentProject["environmentId"];
  readonly assessmentId: string;
  readonly onChanged: () => void;
  readonly onDeleted: () => void;
  readonly onInherited: (id: string) => void;
}) {
  const gt = useGT();
  const [targetValue, setTargetValue] = useState("");
  const [targetKind, setTargetKind] = useState<AssessmentTarget["kind"]>("root_domain");
  const [adding, setAdding] = useState(false);
  const targetsAtom = assessmentTargets({
    environmentId,
    input: { id: AssessmentId.make(assessmentId) },
  });
  const targetsResult = useAtomValue(targetsAtom);
  const targets = AsyncResult.getOrElse(targetsResult, () => []);
  const refreshTargets = useAtomRefresh(targetsAtom);
  const addTargets = useAtomCommand(assessmentTargetsAdd);
  const removeAssessment = useAtomCommand(assessmentDelete);
  const canDelete = useAtomValue(assessmentDelete.permissionAtom(environmentId));
  const setTrafficCapture = useAtomCommand(assessmentsTrafficCapture);
  const [capturePending, setCapturePending] = useState(false);
  const addTarget = async () => {
    const value = targetValue.trim();
    if (value.length === 0) return;
    setAdding(true);
    const outcome = await addTargets({
      environmentId,
      input: {
        assessmentId: AssessmentId.make(assessmentId),
        entries: [{ kind: targetKind, value }],
      },
    });
    setAdding(false);
    if (outcome._tag === "Success") {
      setTargetValue("");
      refreshTargets();
      onChanged();
    }
  };
  const atom = assessmentsOverview({
    environmentId,
    input: { id: AssessmentId.make(assessmentId) },
  });
  const coverageAtom = assessmentsCoverage({
    environmentId,
    input: { id: AssessmentId.make(assessmentId) },
  });
  const refreshCoverage = useAtomRefresh(coverageAtom);
  const coverageResult = useAtomValue(coverageAtom);
  const coverage = AsyncResult.getOrElse(coverageResult, () => null);
  const result = useAtomValue(atom);
  const refreshOverview = useAtomRefresh(atom);
  const data = AsyncResult.getOrElse(result, () => null);
  const remove = async () => {
    const confirmed = await confirmDestructive(
      gt`Delete this assessment?`,
      gt`Its work stops and it leaves the list. This cannot be undone.`,
    );
    if (!confirmed) return;
    const outcome = await removeAssessment({
      environmentId,
      input: { id: AssessmentId.make(assessmentId) },
    });
    if (outcome._tag === "Success") {
      onDeleted();
      onChanged();
    }
  };
  if (result._tag === "Failure") {
    return (
      <p className="text-error">
        <T>Could not load this assessment.</T>
      </p>
    );
  }
  if (data === null) {
    return (
      <p className="text-muted-foreground">
        <T>Loading overview…</T>
      </p>
    );
  }
  return (
    <section className="rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">{data.assessment.title}</h2>
        <div className="flex flex-wrap justify-end gap-2">
          <AssessmentActions
            project={project}
            assessment={data.assessment}
            onChanged={() => {
              refreshOverview();
              onChanged();
            }}
            onTargetsChanged={() => {
              refreshTargets();
              refreshCoverage();
            }}
          />
          <Button
            type="button"
            variant="destructive-outline"
            size="compact"
            disabled={!canDelete}
            onClick={() => void remove()}
          >
            {gt`Delete assessment`}
          </Button>
        </div>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">{data.assessment.goal}</p>
      <Button
        type="button"
        className="mt-3"
        variant={data.assessment.trafficCaptureEnabled ? "secondary" : "outline"}
        size="compact"
        disabled={capturePending}
        onClick={async () => {
          setCapturePending(true);
          const outcome = await setTrafficCapture({
            environmentId,
            input: {
              id: AssessmentId.make(assessmentId),
              enabled: !data.assessment.trafficCaptureEnabled,
            },
          });
          setCapturePending(false);
          if (outcome._tag === "Success") onChanged();
        }}
      >
        {data.assessment.trafficCaptureEnabled ? gt`Traffic capture on` : gt`Traffic capture off`}
      </Button>
      <p className="mt-3 text-sm">
        {gt`Coverage: ${{ covered: coverage?.counts.covered ?? 0 }} of ${{ total: coverage?.counts.targets ?? 0 }} targets`}
      </p>
      {coverage === null || coverage.entries.length === 0 ? null : (
        <ul className="mt-2 grid gap-1 text-xs">
          {coverage.entries.map((entry) => (
            <li key={entry.id}>
              {gt`${entry.covered ? "covered" : "uncovered"} ${entry.kind} ${entry.value} (${entry.factCount} facts, ${entry.findingCount} findings)`}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <Select
          value={targetKind}
          onValueChange={(value) => {
            if (value !== null) setTargetKind(value as AssessmentTarget["kind"]);
          }}
        >
          <SelectTrigger aria-label={gt`Target kind`} className="w-36">
            <SelectValue>{targetKind}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {(["root_domain", "subdomain", "ip", "cidr", "keyword", "asset"] as const).map(
              (kind) => (
                <SelectItem key={kind} value={kind}>
                  {kind}
                </SelectItem>
              ),
            )}
          </SelectPopup>
        </Select>
        <Input
          value={targetValue}
          onChange={(event) => setTargetValue(event.target.value)}
          placeholder={gt`Target value`}
          className="w-64"
        />
        <Button
          type="button"
          disabled={adding || targetValue.trim().length === 0}
          onClick={() => void addTarget()}
        >
          <T>Add target</T>
        </Button>
      </div>
      {targets.length === 0 ? null : (
        <ul className="mt-3 grid gap-1 text-sm">
          {targets.map((target) => (
            <li key={target.id}>
              <span className="font-mono text-xs">{target.kind}</span> {target.value}{" "}
              <span className="text-xs text-muted-foreground">({target.source})</span>
            </li>
          ))}
        </ul>
      )}
      <dl className="mt-3 grid grid-cols-3 gap-2 text-sm">
        <div>
          <dt className="text-muted-foreground">
            <T>Facts</T>
          </dt>
          <dd>{data.counts.facts}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">
            <T>Open intents</T>
          </dt>
          <dd>{data.counts.openIntents}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">
            <T>Findings</T>
          </dt>
          <dd>{data.counts.findings}</dd>
        </div>
      </dl>
      {data.openIntents.length > 0 ? (
        <ul className="mt-3 list-disc pl-5 text-sm">
          {data.openIntents.map((intent) => (
            <li key={intent.id}>{intent.summary}</li>
          ))}
        </ul>
      ) : null}
      <AssessmentExplorationPanel
        project={project}
        overview={data}
        onChanged={() => {
          refreshOverview();
          onChanged();
        }}
      />
      <AssessmentOperationsPanel
        project={project}
        assessment={data.assessment}
        onChanged={() => {
          refreshOverview();
          onChanged();
        }}
        onInherited={onInherited}
      />
    </section>
  );
}
