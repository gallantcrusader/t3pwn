import { useAtomValue } from "@effect/atom-react";
import {
  type ActiveDownload,
  activeDownloadCopy,
  downloadDecisionOutcome,
  downloadRequestPrompt,
} from "@t3tools/client-runtime/state/asset-downloads";
import type { AssetDownloadRequest } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useKeepAwake } from "expo-keep-awake";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent } from "react";
import { Platform } from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { FullWindowOverlay } from "react-native-screens";

import { Toast } from "../../components/ui/Toast";
import { useBarInset } from "../../components/ui/useBarInset";
import { MOBILE_MOTION } from "../../lib/designTokens";
import {
  activeAssetDownloads,
  decideAssetDownload,
  pendingAssetDownloadRequests,
  useDownloadCopyContext,
} from "../../state/assetDownloads";
import { useEnvironments } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { approvalPrompts, watchApprovalPrompts } from "./approvalPrompts";

/** Asks to approve downloads other devices request from the environments this phone may decide for. */
export function DownloadApprovalCoordinator() {
  const { environments } = useEnvironments();
  return (
    <>
      {environments
        .filter(
          (environment) =>
            environment.connection.phase === "connected" && environment.serverConfig !== undefined,
        )
        .map((environment) => (
          <EnvironmentDownloadRequests
            key={environment.environmentId}
            environmentId={environment.environmentId}
            environmentLabel={environment.label}
          />
        ))}
    </>
  );
}

interface WatchedEnvironment {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}

// The server opens the request stream only for a session that may decide.
function EnvironmentDownloadRequests(props: WatchedEnvironment) {
  return useAtomValue(decideAssetDownload.permissionAtom(props.environmentId)) ? (
    <DownloadRequestWatcher {...props} />
  ) : null;
}

function DownloadRequestWatcher(props: WatchedEnvironment) {
  const m = useMessages();
  const requests = useAtomValue(pendingAssetDownloadRequests(props.environmentId));
  const decide = useAtomCommand(decideAssetDownload, { reportFailure: false });

  const offerPrompts = useEffectEvent((pending: ReadonlyArray<AssetDownloadRequest>) => {
    const { environmentId } = props;
    const prompts = pending.map((request) => {
      const copy = downloadRequestPrompt(request, props.environmentLabel, m);
      const answer = (decision: "approve" | "deny") => () =>
        decide({ environmentId, input: { requestId: request.requestId, decision } }).then(
          downloadDecisionOutcome,
        );
      return {
        id: `download:${request.requestId}`,
        kind: "download" as const,
        environmentId,
        title: copy.alertTitle,
        message: copy.alertMessage,
        approveFailure: copy.approveFailure,
        denyFailure: copy.denyFailure,
        resolve: m,
        approve: answer("approve"),
        deny: answer("deny"),
      };
    });
    // A request that was withdrawn or answered elsewhere must not surface as a stale alert.
    const waiting = new Set(prompts.map((prompt) => prompt.id));
    approvalPrompts.drop(
      (prompt) =>
        prompt.kind === "download" &&
        prompt.environmentId === environmentId &&
        !waiting.has(prompt.id),
    );
    approvalPrompts.offer(prompts);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this host with the module-level prompt queue and drops its prompts when it goes away
  useEffect(
    () => watchApprovalPrompts({ kind: "download", environmentId: props.environmentId }),
    [props.environmentId],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a change on the download request stream opens or withdraws a native alert
  useEffect(() => {
    offerPrompts(requests);
  }, [requests]);

  return null;
}

/** Shows the newest download in progress, with its Cancel, and keeps the screen on meanwhile. */
export function DownloadActivityOverlay() {
  const newest = useAtomValue(activeAssetDownloads).at(-1);
  if (!newest) return null;
  const toast = <ActiveDownloadToast entry={newest} />;
  // A full-screen modal takes the root's views out of the window and a sheet covers them, and a
  // download can start inside either. The window overlay sits above whatever is presented then.
  return Platform.OS === "ios" ? (
    <FullWindowOverlay unstable_accessibilityContainerViewIsModal={false}>
      {toast}
    </FullWindowOverlay>
  ) : (
    toast
  );
}

function ActiveDownloadToast({ entry }: { readonly entry: ActiveDownload }) {
  const gt = useGT();
  const m = useMessages();
  const top = useBarInset() + 8;
  const copy = activeDownloadCopy(entry, useDownloadCopyContext(entry.environmentId), m);
  // A locked phone drops the socket, and the request lives only as long as its socket.
  useKeepAwake("asset-download", { suppressDeactivateWarnings: true });
  return (
    <Animated.View
      entering={FadeIn.duration(MOBILE_MOTION.enter).reduceMotion(ReduceMotion.System)}
      exiting={FadeOut.duration(MOBILE_MOTION.exit).reduceMotion(ReduceMotion.System)}
      className="absolute inset-x-3 z-[100]"
      style={{ top }}
      pointerEvents="box-none"
    >
      <Toast
        busy
        message={copy.title}
        description={copy.body ?? undefined}
        action={{ label: gt`Cancel`, onPress: entry.cancel }}
      />
    </Animated.View>
  );
}
