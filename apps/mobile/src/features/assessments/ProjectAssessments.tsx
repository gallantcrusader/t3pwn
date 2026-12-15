import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { createAssessmentsEnvironmentAtoms } from "@t3tools/client-runtime/state/assessments";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { AssessmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";

const atoms = createAssessmentsEnvironmentAtoms(connectionAtomRuntime);

/** Remote controls for a project's assessments; starting one stays on the web surface. */
export function ProjectAssessments({ project }: { project: EnvironmentProject }) {
  const gt = useGT();
  const atom = atoms.list({
    environmentId: project.environmentId,
    input: { projectId: project.id, limit: 20 },
  });
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const control = useAtomCommand(atoms.control);
  const canControl = useAtomValue(atoms.control.permissionAtom(project.environmentId));
  const [pending, setPending] = useState<AssessmentId | null>(null);
  const data = AsyncResult.getOrElse(result, () => null);
  const setStatus = async (id: AssessmentId, action: "pause" | "resume" | "stop") => {
    setPending(id);
    await control({ environmentId: project.environmentId, input: { id, action } });
    setPending(null);
    refresh();
  };
  return (
    <SettingsSection title={gt`Assessments · ${{ project: project.title }}`}>
      <View className="gap-3 p-4">
        {result._tag === "Failure" ? (
          <Text className="text-danger">
            <T>Could not load assessments. Refresh to try again.</T>
          </Text>
        ) : data === null ? (
          <Text>
            <T>Loading assessments…</T>
          </Text>
        ) : data.assessments.length === 0 ? (
          <Text>
            <T>No assessments.</T>
          </Text>
        ) : (
          data.assessments.map((assessment) => (
            <View key={assessment.id} className="gap-1 rounded-lg border border-border p-3">
              <Text className="text-sm font-medium">{assessment.title}</Text>
              <Text className="text-sm text-foreground-muted">
                {gt`Status: ${assessment.status} · paused: ${assessment.paused ? "yes" : "no"}`}
              </Text>
              {canControl ? (
                <View className="flex-row gap-2">
                  <Button
                    label={assessment.paused ? gt`Resume` : gt`Pause`}
                    size="compact"
                    disabled={pending !== null}
                    onPress={() => setStatus(assessment.id, assessment.paused ? "resume" : "pause")}
                  />
                  <Button
                    label={gt`Stop`}
                    size="compact"
                    disabled={pending !== null || assessment.status === "stopped"}
                    onPress={() => setStatus(assessment.id, "stop")}
                  />
                </View>
              ) : null}
            </View>
          ))
        )}
      </View>
    </SettingsSection>
  );
}
