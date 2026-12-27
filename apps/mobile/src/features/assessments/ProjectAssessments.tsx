import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { Assessment, AssessmentId } from "@t3tools/contracts/assessment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { assessmentOperationsEnvironment, assessmentsEnvironment } from "../../state/assessments";
import { useEnvironmentServerConfig } from "../../state/entities";
import { SettingsSection } from "../settings/components/SettingsSection";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { ProjectAssessmentSchedules } from "./ProjectAssessmentSchedules";
import { ProjectAssessmentTemplates } from "./ProjectAssessmentTemplates";
import { useReportedCommand } from "./useReportedCommand";

const isArchivable = (assessment: Assessment) =>
  !["queued", "running", "settling"].includes(assessment.status);

/** Findings, tags, instructions and fallback models stay on the web surface. */
export function ProjectAssessments({ project }: { project: EnvironmentProject }) {
  const gt = useGT();
  const { environmentId } = project;
  const [archived, setArchived] = useState(false);
  // Older servers have no template revisions, recurring assessments or archive filter.
  const config = useEnvironmentServerConfig(environmentId);
  const operations = config?.environment.capabilities.scheduledAssessments === true;
  const atom = assessmentsEnvironment.list({
    environmentId,
    input: { projectId: project.id, limit: 20, ...(operations ? { archived } : {}) },
  });
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const failure = gt`Could not update the assessment`;
  const control = useReportedCommand(assessmentsEnvironment.control, failure);
  const start = useReportedCommand(
    assessmentsEnvironment.engineStart,
    gt`Could not start the assessment`,
  );
  const modelSelection = scheduledTaskDefaultModel(config, project);
  const archive = useReportedCommand(assessmentOperationsEnvironment.archive, failure);
  const canControl = useAtomValue(assessmentsEnvironment.control.permissionAtom(environmentId));
  const [pending, setPending] = useState<AssessmentId | null>(null);
  const data = AsyncResult.getOrElse(result, () => null);
  const setStatus = async (id: AssessmentId, action: "pause" | "resume" | "stop") => {
    setPending(id);
    await control({ environmentId, input: { id, action } });
    setPending(null);
    refresh();
  };
  const startCreated = async (id: AssessmentId) => {
    if (modelSelection === null) return;
    setPending(id);
    await start({ environmentId, input: { assessmentId: id, modelSelection } });
    setPending(null);
    refresh();
  };
  const toggleArchived = async (id: AssessmentId) => {
    setPending(id);
    await archive({ environmentId, input: { assessmentId: id, archived: !archived } });
    setPending(null);
    refresh();
  };
  return (
    <>
      <SettingsSection title={gt`Assessments · ${{ project: project.title }}`}>
        <View className="gap-3 p-4">
          {operations ? (
            <SegmentedControl
              variant="card"
              options={[
                {
                  value: "active",
                  label: gt({ context: "filter, assessments that are not archived" })`Active`,
                },
                {
                  value: "archived",
                  label: gt({ context: "filter, archived assessments" })`Archived`,
                },
              ]}
              selected={archived ? "archived" : "active"}
              onSelect={(value) => setArchived(value === "archived")}
            />
          ) : null}
          {result._tag === "Failure" ? (
            <Text className="text-danger">
              <T>Could not load assessments. Refresh to try again.</T>
            </Text>
          ) : data === null ? (
            <Text>
              <T>Loading assessments…</T>
            </Text>
          ) : data.assessments.length === 0 ? (
            <Text>{archived ? gt`No archived assessments.` : gt`No assessments.`}</Text>
          ) : (
            data.assessments.map((assessment) => (
              <View key={assessment.id} className="gap-1 rounded-lg border border-border p-3">
                <Text className="text-sm font-medium">{assessment.title}</Text>
                <Text className="text-sm text-foreground-muted">
                  {gt`Status: ${assessment.status} · paused: ${assessment.paused ? "yes" : "no"}`}
                </Text>
                {canControl ? (
                  <View className="flex-row flex-wrap gap-2">
                    {archived ? null : assessment.status === "created" ? (
                      <Button
                        label={gt`Start`}
                        size="compact"
                        disabled={pending !== null || modelSelection === null}
                        onPress={() => void startCreated(assessment.id)}
                      />
                    ) : (
                      <>
                        <Button
                          label={assessment.paused ? gt`Resume` : gt`Pause`}
                          size="compact"
                          disabled={pending !== null}
                          onPress={() =>
                            setStatus(assessment.id, assessment.paused ? "resume" : "pause")
                          }
                        />
                        <Button
                          label={gt`Stop`}
                          size="compact"
                          disabled={pending !== null || assessment.status === "stopped"}
                          onPress={() => setStatus(assessment.id, "stop")}
                        />
                      </>
                    )}
                    {operations && (archived || isArchivable(assessment)) ? (
                      <Button
                        label={
                          archived
                            ? gt`Unarchive`
                            : gt({ context: "verb, archives the assessment" })`Archive`
                        }
                        tone="text"
                        size="compact"
                        disabled={pending !== null}
                        onPress={() => void toggleArchived(assessment.id)}
                      />
                    ) : null}
                  </View>
                ) : null}
              </View>
            ))
          )}
          <Button
            label={gt`Refresh`}
            tone="text"
            size="compact"
            disabled={result.waiting}
            onPress={refresh}
          />
        </View>
      </SettingsSection>
      {operations ? (
        <>
          <ProjectAssessmentSchedules project={project} onRan={refresh} />
          <ProjectAssessmentTemplates
            project={project}
            onStarted={() => {
              setArchived(false);
              refresh();
            }}
          />
        </>
      ) : null}
    </>
  );
}
