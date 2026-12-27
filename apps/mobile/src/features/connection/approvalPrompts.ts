import { createApprovalPromptQueue } from "@t3tools/client-runtime/approval-prompt-queue";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type M, msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";

/** "gone": the request expired or was answered elsewhere before this answer arrived. */
export type ApprovalAnswer = "done" | "failed" | "gone";

export interface ApprovalPrompt {
  readonly id: string;
  readonly kind: "device" | "download";
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly message: string;
  readonly approveFailure: string;
  readonly denyFailure: string;
  readonly resolve: M;
  readonly approve: () => Promise<ApprovalAnswer>;
  readonly deny: () => Promise<ApprovalAnswer>;
}

type PromptSource = Pick<ApprovalPrompt, "kind" | "environmentId">;

const watched = new Set<string>();
const sourceKey = (source: PromptSource) => `${source.kind}:${source.environmentId}`;

// One queue for every host and kind: a second Android alert would replace an unanswered first one.
export const approvalPrompts = createApprovalPromptQueue<ApprovalPrompt>((prompt, answer) => {
  const m = prompt.resolve;
  const isWatched = () => watched.has(sourceKey(prompt));
  const respond = (action: () => Promise<ApprovalAnswer>, failure: string) => () =>
    void action().then((outcome) => {
      // A host that went away or lost access cannot be retried; let the next prompt show.
      if (outcome === "done" || !isWatched()) {
        return answer("done");
      }
      if (outcome === "gone") {
        return Dialog.alert(
          m(msg("Request no longer waiting")),
          m(msg("It expired or was answered elsewhere.")),
          [{ text: m(msg("OK")), onPress: () => answer("done") }],
          { onDismiss: () => answer("done") },
        );
      }
      Dialog.alert(
        failure,
        m(msg("The request is still waiting. Try again.")),
        [{ text: m(msg("OK")), onPress: () => answer(isWatched() ? "retry" : "done") }],
        // Another dialog took the screen; offer the request again on the next update.
        { onDismiss: () => answer("later") },
      );
    });
  Dialog.alert(
    prompt.title,
    prompt.message,
    [
      { text: m(msg("Deny")), onPress: respond(prompt.deny, prompt.denyFailure) },
      { text: m(msg("Approve")), onPress: respond(prompt.approve, prompt.approveFailure) },
    ],
    // Another dialog took the screen; offer the request again on the next update.
    { cancelable: false, onDismiss: () => answer("later") },
  );
});

/** Marks a host's prompts of one kind as answerable. The returned cleanup drops them. */
export function watchApprovalPrompts(source: PromptSource): () => void {
  const key = sourceKey(source);
  watched.add(key);
  return () => {
    watched.delete(key);
    approvalPrompts.drop((prompt) => sourceKey(prompt) === key);
  };
}
