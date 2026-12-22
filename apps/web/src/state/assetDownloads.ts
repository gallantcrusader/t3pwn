import { createAssetDownloadState } from "@t3tools/client-runtime/state/asset-downloads";

import { connectionAtomRuntime } from "../connection/runtime";
import { serverEnvironment } from "./server";

export const {
  download: assetDownload,
  active: activeAssetDownloads,
  pending: pendingAssetDownloadRequests,
  decide: decideAssetDownload,
  canTurnOff: canTurnOffDownloadApprovalAtom,
} = createAssetDownloadState(connectionAtomRuntime, {
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});
