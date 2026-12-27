import { useAtomValue } from "@effect/atom-react";
import {
  downloadDecisionOutcome,
  downloadRequestPrompt,
} from "@t3tools/client-runtime/state/asset-downloads";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect } from "react";

import { m } from "../../i18n/messages.ts";
import { keepAwake } from "../../platform/keepAwake.ts";
import {
  activeAssetDownloads,
  decideAssetDownload,
  pendingAssetDownloadRequests,
} from "../../state/assetDownloads.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { approvalPrompts, watchApprovalPrompts } from "./approvalPrompts.ts";

/**
 * Asks this device to approve the downloads other devices request from the hosts it may decide
 * for. It also keeps the screen awake while a download of its own is waiting or transferring,
 * because a request ends with its connection.
 */
export function DownloadApprovalCoordinator() {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const downloading = useAtomValue(activeAssetDownloads, (held) => held.length > 0);
  useEffect(() => (downloading ? keepAwake() : undefined), [downloading]);
  return (
    <>
      {[...presentations.entries()].map(([environmentId, presentation]) =>
        presentation.connection.phase === "connected" && presentation.serverConfig != null ? (
          <DownloadApprover
            key={environmentId}
            environmentId={environmentId}
            environmentLabel={presentation.entry.target.label}
          />
        ) : null,
      )}
    </>
  );
}

interface EnvironmentProps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}

function DownloadApprover(props: EnvironmentProps) {
  // The server opens the request stream only for a session that may decide.
  const mayDecide = useAtomValue(decideAssetDownload.permissionAtom(props.environmentId));
  return mayDecide ? <DownloadRequestWatcher {...props} /> : null;
}

function DownloadRequestWatcher(props: EnvironmentProps) {
  const { environmentId, environmentLabel } = props;
  const requests = useAtomValue(pendingAssetDownloadRequests(environmentId));

  useEffect(() => watchApprovalPrompts("download", environmentId), [environmentId]);

  useEffect(() => {
    const waiting = new Map(requests.map((request) => [`download:${request.requestId}`, request]));
    // A request that was withdrawn, answered elsewhere or expired must not surface later.
    approvalPrompts.drop(
      (prompt) =>
        prompt.kind === "download" &&
        prompt.environmentId === environmentId &&
        !waiting.has(prompt.id),
    );
    const decide = (requestId: string, decision: "approve" | "deny") => () =>
      runAtomCommand(
        appAtomRegistry,
        decideAssetDownload,
        { environmentId, input: { requestId, decision } },
        { reportFailure: false },
      ).then(downloadDecisionOutcome);
    approvalPrompts.offer(
      [...waiting].flatMap(([id, request]) => {
        if (approvalPrompts.known.has(id)) return [];
        const copy = downloadRequestPrompt(request, environmentLabel, m);
        return [
          {
            id,
            kind: "download",
            environmentId,
            title: copy.alertTitle,
            message: copy.alertMessage,
            approveFailure: copy.approveFailure,
            denyFailure: copy.denyFailure,
            approve: decide(request.requestId, "approve"),
            deny: decide(request.requestId, "deny"),
          },
        ];
      }),
    );
  }, [requests, environmentId, environmentLabel]);

  return null;
}
