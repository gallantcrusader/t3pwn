import { createAssetDownloadState } from "@t3tools/client-runtime/state/asset-downloads";
import { connectionAtomRuntime } from "../connection/runtime.ts";
import { serverEnvironment } from "./server.ts";

export const {
  download: assetDownload,
  active: activeAssetDownloads,
  pending: pendingAssetDownloadRequests,
  canTurnOff: canTurnOffDownloadApproval,
  decide: decideAssetDownload,
} = createAssetDownloadState(connectionAtomRuntime, {
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});
