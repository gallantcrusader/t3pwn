import { useState } from "react";
import { TextInput, View } from "react-native";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react-native";
import { CommandId, type EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { type SecurityWorkflowInputs } from "@t3tools/contracts/securityWorkflow";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { Sheet } from "../../components/ui/Sheet";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { securityWorkflowsEnvironment } from "../../state/securityWorkflows";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { makeTurnCommandMetadata } from "../../lib/commandMetadata";

function WorkflowSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly close: () => void;
  readonly onStarted: (threadId: string) => void;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    securityWorkflowsEnvironment.templates({ environmentId: props.environmentId, input: {} }),
  );
  const templates = query.data ?? [];
  const [templateId, setTemplateId] = useState<string | null>(null);
  const template = templates.find((entry) => entry.id === templateId) ?? templates[0];
  const [inputs, setInputs] = useState<SecurityWorkflowInputs>({
    target: props.workspaceRoot,
    scope: "",
  });
  const [pending, setPending] = useState(false);
  const start = useAtomCommand(securityWorkflowsEnvironment.start);
  const canStart = useAtomValue(
    securityWorkflowsEnvironment.start.permissionAtom(props.environmentId),
  );
  const ready =
    template && template.inputs.every((field) => !field.required || inputs[field.name]?.trim());
  const submit = async () => {
    if (!ready || !template || pending) return;
    setPending(true);
    const result = await start({
      environmentId: props.environmentId,
      input: {
        templateId: template.id,
        revision: template.revision,
        inputs,
        commandId: CommandId.make(makeTurnCommandMetadata().commandId),
        projectId: props.projectId,
        modelSelection: props.modelSelection,
        runtimeMode: props.runtimeMode,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        creationSource: "mobile",
      },
    });
    setPending(false);
    if (AsyncResult.isSuccess(result)) {
      props.close();
      props.onStarted(result.value.threadId);
    }
  };
  return (
    <Sheet title={gt`Security workflows`} onClose={props.close} dismissDisabled={pending}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 px-5 pt-2 pb-8"
      >
        <Text>
          <T>
            Choose a template. Runs use this project folder and the model selected in your draft.
          </T>
        </Text>
        {query.error ? <Text accessibilityRole="alert">{query.error}</Text> : null}
        {templates.length === 0 && !query.error ? (
          <Text>
            <T>Loading templates…</T>
          </Text>
        ) : null}
        <ListSection title={gt({ context: "heading for the workflow template list" })`Template`}>
          {templates.map((entry, index) => (
            <ListChoiceRow
              key={entry.id}
              label={entry.name}
              description={entry.description}
              selected={entry.id === template?.id}
              separated={index > 0}
              onPress={() => setTemplateId(entry.id)}
            />
          ))}
        </ListSection>
        {template?.inputs.map((field) => (
          <View key={field.name} className="gap-2">
            <Text>
              {field.label}
              {field.required ? " *" : ""}
            </Text>
            <TextInput
              accessibilityLabel={field.label}
              value={inputs[field.name] ?? ""}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={32_000}
              onChangeText={(value) => setInputs({ ...inputs, [field.name]: value })}
              className="min-h-12 rounded-xl border border-divider bg-input px-3 py-3 text-foreground"
            />
          </View>
        ))}
        <Button
          label={gt`Start workflow`}
          disabled={!ready || !canStart || pending}
          loading={pending}
          onPress={() => void submit()}
        />
      </ScrollView>
    </Sheet>
  );
}

export function SecurityWorkflowButton(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly modelSelection: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly onStarted: (threadId: string) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        label={gt`Start a security workflow`}
        tone="text"
        size="compact"
        disabled={!props.modelSelection}
        onPress={() => setOpen(true)}
      />
      {open && props.modelSelection ? (
        <WorkflowSheet
          {...props}
          modelSelection={props.modelSelection}
          close={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
