import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type DownloadGrant,
  downloadFailureCopy,
  downloadSettingCopy,
  fileLinkDownload,
} from "@t3tools/client-runtime/state/asset-downloads";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type AssetDownloadResource } from "@t3tools/contracts/assets";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { getMessages, msg, useMessages, useGT } from "gt-react";

import { resolveAssetUrl } from "~/assets/assetUrls";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { assetDownload, canTurnOffDownloadApprovalAtom } from "~/state/assetDownloads";
import { assetEnvironment } from "~/state/assets";
import { readEnvironment } from "~/state/environments";
import { readPreparedConnection, useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

import { downloadMedia } from "../media/mediaContent";
import { toastManager } from "../ui/toast";

// A download outlives the view that started it, so these read the app's state when they run.
async function saveGrantedFile(
  environmentId: EnvironmentId,
  grant: DownloadGrant,
  signal: AbortSignal,
) {
  const httpBaseUrl = readPreparedConnection(environmentId)?.httpBaseUrl;
  const url = httpBaseUrl ? resolveAssetUrl(httpBaseUrl, grant.relativeUrl) : null;
  if (!url) {
    throw new Error((await getMessages())(msg("Reconnect to the environment and try again.")));
  }
  await downloadMedia(url, grant.fileName, signal);
}

async function reportDownloadFailure(
  environmentId: EnvironmentId,
  fileName: string,
  error: unknown,
) {
  const m = await getMessages();
  const environmentLabel = readEnvironment(environmentId)?.label ?? m(msg("this environment"));
  const { title, body } = downloadFailureCopy(
    error,
    {
      fileName,
      environmentLabel,
      settingLabel: downloadSettingCopy(environmentLabel, m).label,
      canChangeSetting: appAtomRegistry.get(canTurnOffDownloadApprovalAtom(environmentId)),
    },
    m,
  );
  toastManager.add({
    // Two presses share one download, and so one report of how it ended.
    id: `download-failure:${environmentId}:${fileName}`,
    type: "error",
    title,
    description: body,
  });
}

/**
 * Saves a host file to this device. An image or a video is fetched as it always was. Any other
 * file is a download: the environment may ask someone to approve it first, and
 * `DownloadApprovalCoordinator` shows it while it waits and transfers.
 */
export function useAssetDownload(environmentId: EnvironmentId | null) {
  const m = useMessages();
  const gt = useGT();
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const createUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const download = useAtomCommand(assetDownload, { reportFailure: false });
  if (!canReadFiles || environmentId === null) return null;
  return (target: AssetDownloadResource | Promise<AssetDownloadResource>) => {
    let progressToast: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    return (async () => {
      const held = await target;
      const file = fileLinkDownload(
        held._tag === "media-file"
          ? { threadId: held.threadId, fullPath: held.path }
          : { cwd: held.cwd, relativePath: held.path },
      );
      if (file === null) throw new Error(gt`The file could not be loaded. Try again.`);
      if (file.media === null) {
        const result = await download({
          environmentId,
          input: {
            resource: file.resource,
            fileName: file.fileName,
            save: (grant, signal) => saveGrantedFile(environmentId, grant, signal),
          },
        });
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          await reportDownloadFailure(
            environmentId,
            file.fileName,
            squashAtomCommandFailure(result),
          );
        }
        return;
      }
      timer = setTimeout(() => {
        progressToast = toastManager.add({
          type: "loading",
          title: gt`Preparing file download…`,
        });
      }, 300);
      const httpBaseUrl = readPreparedConnection(environmentId)?.httpBaseUrl;
      if (!httpBaseUrl) throw new Error(gt`Reconnect to the environment and try again.`);
      const result = await createUrl({
        environmentId,
        input: { resource: { ...file.resource, disposition: "attachment" } },
      });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      const url = resolveAssetUrl(httpBaseUrl, result.value.relativeUrl);
      if (!url) throw new Error(gt`The file could not be loaded. Try again.`);
      await downloadMedia(url, file.fileName);
      if (progressToast !== undefined) toastManager.close(progressToast);
    })()
      .finally(() => clearTimeout(timer))
      .catch((cause: unknown) =>
        toastManager.add({
          id: progressToast,
          type: "error",
          title: gt`Could not download file`,
          description: thrownErrorMessage(cause, m) ?? gt`Please try again.`,
        }),
      );
  };
}

/** `useAssetDownload` for a file named by its workspace folder and path. */
export function useFileDownload(environmentId: EnvironmentId | null) {
  const download = useAssetDownload(environmentId);
  if (download === null) return null;
  return async (cwd: string, filePath: string | Promise<string> | readonly string[]) => {
    for (const path of Array.isArray(filePath) ? filePath : [await filePath]) {
      await download({ _tag: "draft-workspace-file", cwd, path });
    }
  };
}
