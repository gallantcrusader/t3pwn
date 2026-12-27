import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { createAssessmentsEnvironmentAtoms } from "@t3tools/client-runtime/state/assessments";
import { createFindingsQueries } from "@t3tools/client-runtime/state/findings";
import { createPolicyEnvironmentAtoms } from "@t3tools/client-runtime/state/policy";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { ActionRow, TextBlock } from "./controls.tsx";

const assessments = createAssessmentsEnvironmentAtoms(connectionAtomRuntime);
const findings = createFindingsQueries(connectionAtomRuntime);
const policy = createPolicyEnvironmentAtoms(connectionAtomRuntime);

/** Read-only security state with remote controls: assessments, findings and pending approvals. */
export function SecuritySections({
  member,
  showApprovals,
}: {
  readonly member: EnvironmentProject;
  readonly showApprovals: boolean;
}) {
  const m = useMessages();
  const { environmentId } = member;
  const assessmentAtom = assessments.list({
    environmentId,
    input: { projectId: member.id, limit: 8 },
  });
  const findingAtom = findings.list({
    environmentId,
    input: { projectId: member.id, cursor: 0, limit: 8 },
  });
  const approvalAtom = policy.approvals({
    environmentId,
    input: { status: "pending", limit: 8 },
  });
  const assessmentResult = useAtomValue(assessmentAtom);
  const findingResult = useAtomValue(findingAtom);
  const approvalResult = useAtomValue(approvalAtom);
  const refreshAssessments = useAtomRefresh(assessmentAtom);
  const refreshApprovals = useAtomRefresh(approvalAtom);
  const [pending, setPending] = useState(false);
  const assessmentData = AsyncResult.getOrElse(assessmentResult, () => null);
  const findingData = AsyncResult.getOrElse(findingResult, () => null);
  const approvalData = AsyncResult.getOrElse(approvalResult, () => null);
  const control = async (id: string, action: "pause" | "resume" | "stop") => {
    setPending(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      assessments.control,
      { environmentId, input: { id: id as never, action } },
      { reportFailure: false },
    );
    setPending(false);
    if (result._tag === "Success") refreshAssessments();
  };
  const decide = async (id: string, decision: "allow" | "deny") => {
    setPending(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      policy.decideApproval,
      { environmentId, input: { id: id as never, decision } },
      { reportFailure: false },
    );
    setPending(false);
    if (result._tag === "Success") refreshApprovals();
  };
  return (
    <>
      <GroupedSection title={m(msg`Assessments · ${{ project: member.title }}`)}>
        {assessmentResult._tag === "Failure" ? (
          <TextBlock tone="danger" lines={[m(msg("Could not load assessments."))]} />
        ) : assessmentData === null ? (
          <TextBlock lines={[m(msg("Loading assessments…"))]} />
        ) : assessmentData.assessments.length === 0 ? (
          <TextBlock lines={[m(msg("No assessments."))]} />
        ) : (
          <>
            <TextBlock
              lines={assessmentData.assessments.map(
                (assessment) => `${assessment.title} · ${assessment.status}`,
              )}
            />
            {assessmentData.assessments
              .filter(
                (assessment) => assessment.status !== "stopped" && assessment.status !== "done",
              )
              .slice(0, 3)
              .map((assessment) => (
                <ActionRow
                  key={`${assessment.id}:control`}
                  icon={assessment.paused ? "play" : "pause"}
                  title={
                    assessment.paused
                      ? m(msg`Resume ${{ title: assessment.title }}`)
                      : m(msg`Pause ${{ title: assessment.title }}`)
                  }
                  busy={pending}
                  onPress={() =>
                    void control(assessment.id, assessment.paused ? "resume" : "pause")
                  }
                />
              ))}
          </>
        )}
      </GroupedSection>
      <GroupedSection title={m(msg("Findings"))}>
        {findingResult._tag === "Failure" ? (
          <TextBlock tone="danger" lines={[m(msg("Could not load findings."))]} />
        ) : findingData === null ? (
          <TextBlock lines={[m(msg("Loading findings…"))]} />
        ) : findingData.findings.length === 0 ? (
          <TextBlock lines={[m(msg("No findings."))]} />
        ) : (
          <TextBlock
            lines={findingData.findings.map((finding) => `${finding.severity} · ${finding.title}`)}
          />
        )}
      </GroupedSection>
      {showApprovals ? (
        <GroupedSection title={m(msg("Pending approvals"))}>
          {approvalResult._tag === "Failure" ? (
            <TextBlock tone="danger" lines={[m(msg("Could not load approvals."))]} />
          ) : approvalData === null ? (
            <TextBlock lines={[m(msg("Loading approvals…"))]} />
          ) : approvalData.approvals.length === 0 ? (
            <TextBlock lines={[m(msg("No tool calls are waiting for approval."))]} />
          ) : (
            approvalData.approvals.flatMap((approval) => [
              <ActionRow
                key={`${approval.id}:allow`}
                icon="checkmark.circle"
                title={m(msg`Allow ${{ tool: approval.toolName }}`)}
                busy={pending}
                onPress={() => void decide(approval.id, "allow")}
              />,
              <ActionRow
                key={`${approval.id}:deny`}
                icon="xmark.circle"
                title={m(msg`Deny ${{ tool: approval.toolName }}`)}
                busy={pending}
                onPress={() => void decide(approval.id, "deny")}
              />,
            ])
          )}
        </GroupedSection>
      ) : null}
    </>
  );
}
