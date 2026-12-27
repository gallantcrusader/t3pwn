import { useAtomValue } from "@effect/atom-react";
import {
  createAssetDownloadState,
  downloadFailureCopy,
  downloadSettingCopy,
} from "@t3tools/client-runtime/state/asset-downloads";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AssetDownloadResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { type M, msg, useMessages } from "gt-react-native";

import * as Dialog from "../components/ui/Dialog";
import { connectionAtomRuntime } from "../connection/runtime";
import { downloadAttachmentForPreview } from "../lib/attachmentDownload";
import { appAtomRegistry } from "./atom-registry";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";
import { usePreparedConnection } from "./session";
import { useAtomCommand } from "./use-atom-command";

export const {
  download: assetDownload,
  active: activeAssetDownloads,
  pending: pendingAssetDownloadRequests,
  decide: decideAssetDownload,
  canTurnOff: canTurnOffDownloadApprovalAtom,
} = createAssetDownloadState(connectionAtomRuntime, {
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});

const copyContext = (environmentLabel: string | undefined, canChangeSetting: boolean, m: M) => {
  const label = environmentLabel ?? m(msg({ context: "fallback environment name" })`Environment`);
  return {
    environmentLabel: label,
    settingLabel: downloadSettingCopy(label, m).label,
    canChangeSetting,
  };
};

/** What the requester's copy names: the environment, the setting, and whether it may change it. */
export function useDownloadCopyContext(environmentId: EnvironmentId) {
  const m = useMessages();
  const label = useAtomValue(
    environmentPresentations.presentationAtom(environmentId),
    (presentation) => presentation?.entry.target.label,
  );
  return copyContext(label, useAtomValue(canTurnOffDownloadApprovalAtom(environmentId)), m);
}

/**
 * Saves or shares a host file that is not an image or a video, asking first when the
 * environment requires it. One download at a time: a tap while another is in progress does
 * nothing. The download outlives the calling view, so failure is reported in an alert.
 */
export function useSaveOrShareFile(environmentId: EnvironmentId | null) {
  const m = useMessages();
  const connection = usePreparedConnection(environmentId);
  const httpBaseUrl = Option.isSome(connection) ? connection.value.httpBaseUrl : null;
  const download = useAtomCommand(assetDownload, { reportFailure: false });

  return (
    file: {
      readonly resource: AssetDownloadResource;
      readonly fileName: string;
      readonly mimeType: string;
    },
    sourceIdentifier?: string,
  ) => {
    if (environmentId === null || appAtomRegistry.get(activeAssetDownloads).length > 0) return;
    const reportFailure = (error: unknown) => {
      const copy = downloadFailureCopy(
        error,
        {
          fileName: file.fileName,
          ...copyContext(
            appAtomRegistry.get(environmentPresentations.presentationAtom(environmentId))?.entry
              .target.label,
            appAtomRegistry.get(canTurnOffDownloadApprovalAtom(environmentId)),
            m,
          ),
        },
        m,
      );
      Dialog.alert(copy.title, copy.body);
    };
    if (httpBaseUrl === null) {
      reportFailure(new Error(m(msg("Reconnect to the environment and try again."))));
      return;
    }
    void download({
      environmentId,
      input: {
        resource: file.resource,
        fileName: file.fileName,
        save: async (grant, signal) => {
          const url = resolveAssetUrl(httpBaseUrl, grant.relativeUrl);
          if (url === null) {
            throw new Error(m(msg("The file could not be loaded. Reconnect and try again.")));
          }
          const downloaded = await downloadAttachmentForPreview({
            url,
            attachment: { name: grant.fileName, mimeType: file.mimeType },
            signal,
          });
          if (downloaded === null) return;
          // Not awaited: the share sheet stays open as long as the user likes, and the download
          // is over once the file is on disk.
          void downloaded
            .share(new AbortController().signal, sourceIdentifier)
            .catch(reportFailure)
            .finally(downloaded.dispose);
        },
      },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        reportFailure(squashAtomCommandFailure(result));
      }
    });
  };
}
