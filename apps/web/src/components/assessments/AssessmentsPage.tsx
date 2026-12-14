import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AssessmentId, type AssessmentTarget } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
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
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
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
  const listAtom = assessmentsList({
    environmentId: project.environmentId,
    input: { projectId: project.id },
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
            disabled={pending || title.trim().length === 0}
            onClick={() => void createAssessment()}
          >
            <T>Create assessment</T>
          </Button>
        </div>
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
            <T>No assessments yet.</T>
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
                <span className="text-xs uppercase text-muted-foreground">{assessment.status}</span>
                <span className="block font-medium">{assessment.title}</span>
                <span className="block text-sm text-muted-foreground">{assessment.goal}</span>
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
          />
        ) : null}
      </div>
    </WorkspacePageContainer>
  );
}

function AssessmentOverviewPanel({
  project,
  environmentId,
  assessmentId,
  onChanged,
  onDeleted,
}: {
  readonly project: EnvironmentProject;
  readonly environmentId: EnvironmentProject["environmentId"];
  readonly assessmentId: string;
  readonly onChanged: () => void;
  readonly onDeleted: () => void;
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
  const coverageResult = useAtomValue(coverageAtom);
  const coverage = AsyncResult.getOrElse(coverageResult, () => null);
  const result = useAtomValue(atom);
  const refreshOverview = useAtomRefresh(atom);
  const data = AsyncResult.getOrElse(result, () => null);
  const remove = async () => {
    const outcome = await removeAssessment({
      environmentId,
      input: { id: AssessmentId.make(assessmentId) },
    });
    if (outcome._tag === "Success") {
      onDeleted();
      onChanged();
    }
  };
  if (result._tag === "Failure" || data === null) {
    return (
      <p className="text-muted-foreground">
        <T>Loading overview…</T>
      </p>
    );
  }
  return (
    <section className="rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">{gt`Assessment overview`}</h2>
        <Button type="button" variant="outline" size="compact" onClick={() => void remove()}>
          {gt`Delete assessment`}
        </Button>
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
    </section>
  );
}
