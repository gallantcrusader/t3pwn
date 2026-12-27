import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  type AssessmentIntentAction,
  type AssessmentOverview,
} from "@t3tools/contracts/assessment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import { useState } from "react";
import {
  assessmentControl,
  assessmentDispatchIntent,
  assessmentEngineStart,
  assessmentEngineStatus,
  assessmentHintsAdd,
  assessmentIntentsControl,
  assessmentPlanNextRound,
  assessmentTodos,
  assessmentsActivity,
  assessmentsGraph,
  assessmentUsage,
} from "../../state/assessments";
import { findingReportGenerate, findingReportPackage } from "../../state/findingDelivery";
import { useAtomCommand } from "../../state/use-atom-command";
import { downloadBase64, downloadText, useModelSelection } from "./assessmentFields";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function AssessmentExplorationPanel({
  project,
  overview,
  onChanged,
}: {
  readonly project: EnvironmentProject;
  readonly overview: AssessmentOverview;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const assessmentId = overview.assessment.id;
  const environmentId = project.environmentId;
  const { models, setModelKey, chosen } = useModelSelection(project);
  const [pending, setPending] = useState(false);
  const [hint, setHint] = useState("");
  const graphAtom = assessmentsGraph({
    environmentId,
    input: { assessmentId, nodeLimit: 200, edgeLimit: 400, anchorLimit: 400 },
  });
  const activityAtom = assessmentsActivity({
    environmentId,
    input: { assessmentId, limit: 50 },
  });
  const todosAtom = assessmentTodos({ environmentId, input: { assessmentId } });
  const graph = AsyncResult.getOrElse(useAtomValue(graphAtom), () => null);
  const activity = AsyncResult.getOrElse(useAtomValue(activityAtom), () => null);
  const todos = AsyncResult.getOrElse(useAtomValue(todosAtom), () => []);
  const refreshGraph = useAtomRefresh(graphAtom);
  const refreshActivity = useAtomRefresh(activityAtom);
  const refreshTodos = useAtomRefresh(todosAtom);
  const engineStatusAtom = assessmentEngineStatus({
    environmentId,
    input: { id: assessmentId },
  });
  const engineStatus = AsyncResult.getOrElse(useAtomValue(engineStatusAtom), () => null);
  const refreshEngineStatus = useAtomRefresh(engineStatusAtom);
  const usageAtom = assessmentUsage({ environmentId, input: { assessmentId } });
  const usage = AsyncResult.getOrElse(useAtomValue(usageAtom), () => null);
  const plan = useAtomCommand(assessmentPlanNextRound);
  const dispatch = useAtomCommand(assessmentDispatchIntent);
  const addHints = useAtomCommand(assessmentHintsAdd);
  const controlIntent = useAtomCommand(assessmentIntentsControl);
  const startEngine = useAtomCommand(assessmentEngineStart);
  const controlEngine = useAtomCommand(assessmentControl);
  const generateReport = useAtomCommand(findingReportGenerate);
  const packageReport = useAtomCommand(findingReportPackage);
  const refreshAll = () => {
    refreshGraph();
    refreshActivity();
    refreshTodos();
    refreshEngineStatus();
    onChanged();
  };
  const runEngine = async () => {
    if (chosen === undefined) return;
    setPending(true);
    const outcome = await startEngine({
      environmentId,
      input: {
        assessmentId,
        modelSelection: chosen.selection,
        workerSlots: overview.assessment.workerSlots,
      },
    });
    setPending(false);
    if (outcome._tag === "Success") refreshAll();
    else console.error("assessment engine start failed", outcome.cause);
  };
  const downloadPackage = async () => {
    setPending(true);
    const outcome = await packageReport({
      environmentId,
      input: { projectId: project.id, assessmentId },
    });
    setPending(false);
    if (outcome._tag === "Success") {
      downloadBase64(outcome.value.filename, outcome.value.contentBase64, "application/zip");
    }
  };
  const downloadReport = async () => {
    setPending(true);
    const outcome = await generateReport({
      environmentId,
      input: { projectId: project.id, assessmentId, format: "markdown" },
    });
    setPending(false);
    if (outcome._tag === "Success") {
      downloadText(outcome.value.filename, outcome.value.content, "text/markdown");
    }
  };
  const control = async (action: "pause" | "resume" | "stop") => {
    setPending(true);
    const outcome = await controlEngine({
      environmentId,
      input: { id: assessmentId, action },
    });
    setPending(false);
    if (outcome._tag === "Success") refreshAll();
  };
  const planRound = async () => {
    if (chosen === undefined) return;
    setPending(true);
    const outcome = await plan({
      environmentId,
      input: {
        assessmentId,
        modelSelection: chosen.selection,
        runtimeMode: "full-access",
        interactionMode: "default",
      },
    });
    setPending(false);
    if (outcome._tag === "Success") refreshAll();
  };
  const dispatchIntent = async (intentId: string) => {
    if (chosen === undefined) return;
    setPending(true);
    const outcome = await dispatch({
      environmentId,
      input: {
        assessmentId,
        intentId,
        modelSelection: chosen.selection,
        runtimeMode: "full-access",
        interactionMode: "default",
      },
    });
    setPending(false);
    if (outcome._tag === "Success") refreshAll();
  };
  const submitHint = async () => {
    const text = hint.trim();
    if (text.length === 0 || pending) return;
    setPending(true);
    const outcome = await addHints({
      environmentId,
      input: { assessmentId, hints: [{ text }] },
    });
    setPending(false);
    if (outcome._tag === "Success") {
      setHint("");
      refreshAll();
    }
  };
  const transitionIntent = async (intentId: string, action: AssessmentIntentAction) => {
    setPending(true);
    const outcome = await controlIntent({
      environmentId,
      input: { assessmentId, intentId, action },
    });
    setPending(false);
    if (outcome._tag === "Success") refreshAll();
  };

  const nodes = graph?.nodes ?? [];
  const openIntents = nodes.filter((node) => node.kind === "intent" && node.state === "open");
  const runningIntents = nodes.filter((node) => node.kind === "intent" && node.state === "running");
  const facts = nodes.filter((node) => node.kind === "fact");
  const hints = nodes.filter((node) => node.kind === "hint");

  return (
    <section className="mt-3 grid gap-4 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">
          <T>Exploration</T>
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={chosen?.value ?? ""}
            onValueChange={(value) => {
              if (value !== null) setModelKey(value);
            }}
          >
            <SelectTrigger aria-label={gt`Planner and worker model`} className="w-64">
              <SelectValue>{chosen?.label ?? gt`No model available`}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {models.map((model) => (
                <SelectItem key={model.value} value={model.value}>
                  {model.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Button
            type="button"
            size="compact"
            disabled={pending || chosen === undefined}
            onClick={() => void planRound()}
          >
            {gt`Plan next round`}
          </Button>
          {engineStatus?.running === true ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="compact"
                disabled={pending}
                onClick={() => void control("pause")}
              >
                {gt`Pause`}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="compact"
                disabled={pending}
                onClick={() => void control("stop")}
              >
                {gt`Stop`}
              </Button>
            </>
          ) : overview.assessment.status === "paused" ? (
            <Button
              type="button"
              size="compact"
              disabled={pending}
              onClick={() => void control("resume")}
            >
              {gt`Resume`}
            </Button>
          ) : (
            <Button
              type="button"
              size="compact"
              disabled={pending || chosen === undefined}
              onClick={() => void runEngine()}
            >
              {gt`Run assessment`}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="compact"
            disabled={pending}
            onClick={() => void downloadReport()}
          >
            {gt`Download report`}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="compact"
            disabled={pending}
            onClick={() => void downloadPackage()}
          >
            {gt`Download evidence package`}
          </Button>
        </div>
      </div>
      {usage === null ? null : (
        <div className="rounded-lg border p-3 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">
            <T>Assessment usage</T>
          </span>
          {gt` · ${usage.reportedTurns} reported turns · ${usage.inputTokens} input · ${usage.outputTokens} output`}
          {usage.unreportedTurns > 0 ? gt` · ${usage.unreportedTurns} turns without usage` : ""}
          {usage.partialTurns > 0 ? gt` · ${usage.partialTurns} partial` : ""}
        </div>
      )}

      <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
        <Input
          value={hint}
          onChange={(event) => setHint(event.target.value)}
          placeholder={gt`Add a hint or constraint for the next round`}
        />
        <Button
          type="button"
          variant="outline"
          size="compact"
          disabled={pending || hint.trim().length === 0}
          onClick={() => void submitHint()}
        >
          {gt`Add hint`}
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-md border p-2 text-sm">
          <p className="font-medium">
            <T>Graph</T>
          </p>
          <p className="text-xs text-muted-foreground">
            {gt`${nodes.length} nodes · ${graph?.edges.length ?? 0} edges · ${graph?.anchors.length ?? 0} anchors`}
          </p>
          <p className="text-xs text-muted-foreground">
            {gt`${openIntents.length} open · ${runningIntents.length} running · ${facts.length} facts · ${hints.length} hints`}
          </p>
          <p className="text-xs text-muted-foreground">
            {gt`Engine: ${engineStatus?.engineStatus ?? "idle"} · ${engineStatus?.activeWorkers ?? 0} active workers`}
          </p>
        </div>
        <div className="rounded-md border p-2 text-sm">
          <p className="font-medium">
            <T>Todos</T>
          </p>
          {todos.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No todos yet.</T>
            </p>
          ) : (
            <ul className="grid gap-1 text-xs">
              {todos.map((todo) => (
                <li key={todo.position}>
                  {todo.status === "completed" ? "✓" : todo.status === "in_progress" ? "•" : "○"}{" "}
                  {todo.text}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="rounded-md border p-2 text-sm">
          <p className="font-medium">
            <T>Activity</T>
          </p>
          <p className="text-xs text-muted-foreground">
            {gt`${activity?.entries.length ?? 0} recent entries`}
          </p>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <h4 className="text-sm font-semibold">
            <T>Open intents</T>
          </h4>
          {openIntents.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <T>No open intents. Plan a round to decompose the goal.</T>
            </p>
          ) : (
            <ul className="mt-1 grid gap-1">
              {openIntents.map((intent) => (
                <li
                  key={intent.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border p-2 text-sm"
                >
                  <span>
                    <span className="text-xs text-muted-foreground">P{intent.priority}</span>{" "}
                    {intent.summary}
                  </span>
                  <span className="flex gap-1">
                    <Button
                      type="button"
                      size="compact"
                      disabled={pending || chosen === undefined}
                      onClick={() => void dispatchIntent(intent.id)}
                    >
                      {gt`Dispatch`}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="compact"
                      disabled={pending}
                      onClick={() => void transitionIntent(intent.id, "cancel")}
                    >
                      {gt`Cancel`}
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {runningIntents.length === 0 ? null : (
            <>
              <h4 className="mt-3 text-sm font-semibold">
                <T>Running intents</T>
              </h4>
              <ul className="mt-1 grid gap-1">
                {runningIntents.map((intent) => (
                  <li
                    key={intent.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border p-2 text-sm"
                  >
                    <span>{intent.summary}</span>
                    <span className="flex gap-1">
                      <Button
                        type="button"
                        size="compact"
                        disabled={pending}
                        onClick={() => void transitionIntent(intent.id, "complete")}
                      >
                        {gt`Complete`}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="compact"
                        disabled={pending}
                        onClick={() => void transitionIntent(intent.id, "block")}
                      >
                        {gt`Block`}
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
        <div>
          <h4 className="text-sm font-semibold">
            <T>Lineage</T>
          </h4>
          {graph === null ? (
            <p className="text-sm text-muted-foreground">
              <T>Loading graph…</T>
            </p>
          ) : graph.edges.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <T>No graph edges yet.</T>
            </p>
          ) : (
            <ul className="mt-1 grid max-h-64 gap-1 overflow-auto font-mono text-xs">
              {graph.edges.map((edge) => (
                <li key={`${edge.srcId}:${edge.rel}:${edge.dstId}`}>
                  {edge.srcId.slice(0, 8)} --{edge.rel}--&gt; {edge.dstId.slice(0, 8)}
                </li>
              ))}
            </ul>
          )}
          <h4 className="mt-3 text-sm font-semibold">
            <T>Recent activity</T>
          </h4>
          {activity === null ? (
            <p className="text-sm text-muted-foreground">
              <T>Loading activity…</T>
            </p>
          ) : activity.entries.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <T>No activity yet.</T>
            </p>
          ) : (
            <ul className="mt-1 grid max-h-64 gap-1 overflow-auto text-xs">
              {activity.entries.map((entry) => (
                <li key={entry.id} className="rounded border p-1">
                  <span className="font-medium">{entry.type}</span>{" "}
                  <span className="text-muted-foreground">{entry.createdAt}</span>
                  {entry.detail === null ? null : (
                    <pre className="mt-1 max-h-20 overflow-auto text-3xs">
                      {JSON.stringify(entry.detail)}
                    </pre>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
