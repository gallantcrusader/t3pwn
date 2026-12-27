import { createApprovalPromptQueue } from "@t3tools/client-runtime/approval-prompt-queue";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { currentAppState } from "../../platform/deviceSignals.ts";
import { showAlert } from "../../ui/uikit.ts";

/** `gone`: the request expired, was withdrawn or was answered elsewhere. */
type ApprovalAnswer = "done" | "failed" | "gone";

interface ApprovalPrompt {
  readonly id: string;
  readonly kind: "device" | "download";
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly message: string;
  readonly approve: () => Promise<ApprovalAnswer>;
  readonly deny: () => Promise<ApprovalAnswer>;
  readonly approveFailure: string;
  readonly denyFailure: string;
}

const watched = new Set<string>();
const watchKey = (kind: ApprovalPrompt["kind"], environmentId: EnvironmentId) =>
  `${kind}:${environmentId}`;
const isWatched = (prompt: ApprovalPrompt) =>
  watched.has(watchKey(prompt.kind, prompt.environmentId));

// Android dismisses an alert on Back or a tap outside. Nothing else on this device can answer a
// download request, so its alert is shown again. Only in the foreground: elsewhere an alert can
// come back unanswered at once, and showing that one again would never stop.
const unanswered = (prompt: ApprovalPrompt) =>
  prompt.kind === "download" && currentAppState() === "active" ? "retry" : "later";

/** Every approval this device is asked for, device or download, one alert at a time. */
export const approvalPrompts = createApprovalPromptQueue<ApprovalPrompt>((prompt, answer) => {
  void (async () => {
    const choice = await showAlert(prompt.title, prompt.message, [
      { title: m(msg("Deny")), style: "destructive" },
      { title: m(msg("Approve")), style: "default" },
    ]);
    if (choice !== 0 && choice !== 1) {
      answer(unanswered(prompt));
      return;
    }
    const outcome = await (choice === 1 ? prompt.approve : prompt.deny)();
    if (outcome === "done" || !isWatched(prompt)) {
      answer("done");
      return;
    }
    if (outcome === "gone") {
      await showAlert(
        m(msg("Request no longer waiting")),
        m(msg("It expired or was answered elsewhere.")),
        [{ title: m(msg("OK")), style: "default" }],
      );
      answer("done");
      return;
    }
    const retryChoice = await showAlert(
      choice === 1 ? prompt.approveFailure : prompt.denyFailure,
      m(msg("The request is still waiting. Try again.")),
      [{ title: m(msg("OK")), style: "default" }],
    );
    if (retryChoice === 0) {
      answer(isWatched(prompt) ? "retry" : "done");
    } else {
      answer(unanswered(prompt));
    }
  })();
});

/**
 * Marks an environment's prompts of one kind as still wanted. The returned stop forgets the
 * ones that are queued, and an answer already on its way then shows no follow-up alert.
 */
export function watchApprovalPrompts(
  kind: ApprovalPrompt["kind"],
  environmentId: EnvironmentId,
): () => void {
  const key = watchKey(kind, environmentId);
  watched.add(key);
  return () => {
    watched.delete(key);
    approvalPrompts.drop(
      (prompt) => prompt.kind === kind && prompt.environmentId === environmentId,
    );
  };
}
