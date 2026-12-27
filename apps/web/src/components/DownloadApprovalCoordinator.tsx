import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type ActiveDownload,
  activeDownloadCopy,
  downloadDecisionOutcome,
  downloadRequestPrompt,
  downloadSettingCopy,
} from "@t3tools/client-runtime/state/asset-downloads";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { msg, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { getClientSettings } from "../hooks/useSettings";
import { isWindowsPlatform } from "../lib/utils";
import {
  activeAssetDownloads,
  canTurnOffDownloadApprovalAtom,
  decideAssetDownload,
  pendingAssetDownloadRequests,
} from "../state/assetDownloads";
import { useConnectedEnvironmentIds, useEnvironmentLabel } from "../state/environments";
import { useAtomCommand } from "../state/use-atom-command";
import { hasDesktopNotifications } from "../threadNotifications";
import { toastManager } from "./ui/toast";
import { stackedThreadToast } from "./ui/toastHelpers";

/**
 * Shows this client's own downloads while they wait for approval and transfer, and asks
 * whoever may approve about the downloads other devices request.
 */
export function DownloadApprovalCoordinator() {
  const active = useAtomValue(activeAssetDownloads);
  const connected = useConnectedEnvironmentIds();
  return (
    <>
      {active.map((entry) => (
        <DownloadActivityToast key={entry.id} entry={entry} />
      ))}
      {connected.map((environmentId) => (
        <DownloadRequestWatcher key={environmentId} environmentId={environmentId} />
      ))}
    </>
  );
}

// A download nobody has to approve is usually over before a toast for it could be read.
const TRANSFER_TOAST_DELAY_MS = 300;

function DownloadActivityToast({ entry }: { readonly entry: ActiveDownload }) {
  const m = useMessages();
  const environmentLabel = useEnvironmentLabel(entry.environmentId) ?? m(msg("this environment"));
  const canChangeSetting = useAtomValue(canTurnOffDownloadApprovalAtom(entry.environmentId));
  const { title, body } = activeDownloadCopy(
    entry,
    {
      environmentLabel,
      settingLabel: downloadSettingCopy(environmentLabel, m).label,
      canChangeSetting,
    },
    m,
  );
  const cancelLabel = m(msg("Cancel"));
  const { phase, cancel } = entry;
  const shown = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens and updates an imperative toastManager toast to match this download
  useEffect(() => {
    const show = () => {
      const options = {
        ...stackedThreadToast({
          type: "loading",
          title,
          timeout: 0,
          actionProps: { children: cancelLabel, onClick: cancel },
          data: { hideCopyButton: true },
        }),
        // An update keeps what it does not name, so the waiting text has to be cleared.
        description: body ?? undefined,
      };
      if (shown.current !== null) {
        toastManager.update(shown.current, options);
        return;
      }
      const toastId = toastManager.add({
        ...options,
        // Dismissing the toast withdraws the download. The close below forgets the toast first.
        onClose: () => {
          if (shown.current === toastId) cancel();
        },
      });
      shown.current = toastId;
    };
    if (shown.current !== null || phase === "waiting") {
      show();
      return;
    }
    const timer = setTimeout(show, TRANSFER_TOAST_DELAY_MS);
    return () => clearTimeout(timer);
  }, [title, body, cancelLabel, phase, cancel]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the imperative toast when the download ends
  useEffect(
    () => () => {
      const toastId = shown.current;
      shown.current = null;
      if (toastId !== null) toastManager.close(toastId);
    },
    [],
  );

  return null;
}

function DownloadRequestWatcher({ environmentId }: { readonly environmentId: EnvironmentId }) {
  // The request stream is granted only to a session that may decide.
  const mayDecide = useAtomValue(decideAssetDownload.permissionAtom(environmentId));
  return mayDecide ? <DownloadRequestToasts environmentId={environmentId} /> : null;
}

interface ShownRequest {
  readonly toastId: string;
  readonly renderedKey: string;
  readonly notification: Notification | null;
  /** This client answered, so its toast closing is no longer a dismissal. */
  readonly answered: boolean;
}

/** Tells an approver who is looking elsewhere, under the conditions thread notifications use. */
function notifyDownloadRequest(
  requestId: string,
  title: string,
  body: string,
): Notification | null {
  if (
    !hasDesktopNotifications(getClientSettings().notificationMode) ||
    (document.visibilityState === "visible" && document.hasFocus()) ||
    typeof Notification === "undefined" ||
    Notification.permission !== "granted"
  ) {
    return null;
  }
  try {
    const notification = new Notification(title, {
      body,
      silent: true,
      // The tag lets the browser keep one notification when several tabs show the request.
      // Windows closes a toast that reuses a tag as soon as it shows, so it gets none.
      ...(isWindowsPlatform(navigator.platform) ? {} : { tag: requestId }),
    });
    notification.addEventListener("click", () => {
      notification.close();
      window.focus();
      void window.desktopBridge?.revealWindow().catch(() => undefined);
    });
    return notification;
  } catch {
    // Some browsers expose Notification but reject desktop presentation.
    return null;
  }
}

function DownloadRequestToasts({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const environmentLabel = useEnvironmentLabel(environmentId) ?? m(msg("this environment"));
  const requests = useAtomValue(pendingAssetDownloadRequests(environmentId));
  const decide = useAtomCommand(decideAssetDownload, { reportFailure: false });
  const shown = useRef(new Map<string, ShownRequest>());
  const [, setRetryGeneration] = useState(0);

  const answer = async (requestId: string, decision: "approve" | "deny", failureTitle: string) => {
    const tracked = shown.current.get(requestId);
    if (!tracked || tracked.answered) return;
    shown.current.set(requestId, { ...tracked, answered: true });
    toastManager.close(tracked.toastId);
    tracked.notification?.close();
    const result = await decide({ environmentId, input: { requestId, decision } });
    // A request that is gone was answered elsewhere, cancelled or expired: nothing to report.
    if (result._tag !== "Failure" || downloadDecisionOutcome(result) === "gone") return;
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: failureTitle,
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
        }),
      );
    }
    // Forgetting the request offers it again while it is still waiting.
    shown.current.delete(requestId);
    setRetryGeneration((generation) => generation + 1);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens, updates and closes imperative toastManager toasts and desktop notifications to match the pending download requests
  useEffect(() => {
    const pendingIds = new Set(requests.map(({ requestId }) => requestId));
    for (const [id, tracked] of shown.current) {
      if (pendingIds.has(id)) continue;
      // Forgotten before it closes: a tracked toast that closes is read as a dismissal.
      shown.current.delete(id);
      toastManager.close(tracked.toastId);
      tracked.notification?.close();
    }
    for (const request of requests) {
      const id = request.requestId;
      const prompt = downloadRequestPrompt(request, environmentLabel, m);
      const renderedKey = `${prompt.title}\n${prompt.description}`;
      const tracked = shown.current.get(id);
      if (tracked?.answered || tracked?.renderedKey === renderedKey) continue;
      const options = stackedThreadToast({
        type: "info",
        title: prompt.title,
        description: prompt.description,
        timeout: 0,
        actionProps: {
          children: m(msg("Approve")),
          onClick: () => void answer(id, "approve", prompt.approveFailure),
        },
        data: {
          hideCopyButton: true,
          secondaryActionProps: {
            children: m(msg("Deny")),
            onClick: () => void answer(id, "deny", prompt.denyFailure),
          },
        },
      });
      if (tracked) {
        toastManager.update(tracked.toastId, options);
        shown.current.set(id, { ...tracked, renderedKey });
        continue;
      }
      shown.current.set(id, {
        toastId: toastManager.add({
          ...options,
          onClose: () => void answer(id, "deny", prompt.denyFailure),
        }),
        renderedKey,
        notification: notifyDownloadRequest(id, prompt.title, prompt.notificationBody),
        answered: false,
      });
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes this environment's imperative toasts and notifications when it disconnects or loses the right to decide
  useEffect(() => {
    const tracked = shown.current;
    return () => {
      const open = [...tracked.values()];
      // Cleared before they close, so losing the environment denies nothing.
      tracked.clear();
      for (const { toastId, notification } of open) {
        toastManager.close(toastId);
        notification?.close();
      }
    };
  }, []);

  return null;
}
