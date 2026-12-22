import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import { fileLinkDownload } from "@t3tools/client-runtime/state/asset-downloads";
import { resolveMarkdownLinkPresentation } from "../../lib/markdownLinks";
import type { MarkdownFileContextMenu } from "../../native/SelectableMarkdownText.types";
import { mSource, msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

import {
  isAbsolutePath,
  resolveFileLinkPath,
  resolveWorkspaceFilePath,
  resolveWorkspaceRelativeFilePath,
} from "../files/filePath";

export interface FileChipTarget {
  readonly fullPath?: string;
  readonly relativePath?: string;
}

export function fileChipClipboardPath(
  target: FileChipTarget,
  action: "copy-full-path" | "copy-relative-path",
): string | undefined {
  const path = action === "copy-full-path" ? target.fullPath : target.relativePath;
  return path === undefined ? undefined : formatFilePathForClipboard(path, target.fullPath);
}

export function resolveFileChipTarget(
  href: string,
  workspaceRoot: string | null | undefined,
  homeDirectory?: string,
): FileChipTarget | null {
  const presentation = resolveMarkdownLinkPresentation(href);
  if (presentation.kind !== "file") return null;
  const path = resolveFileLinkPath(workspaceRoot, presentation.path, homeDirectory);
  if (path === null) return null;
  const relativePath = resolveWorkspaceRelativeFilePath(workspaceRoot, path);
  const fullPath = isAbsolutePath(path)
    ? path
    : workspaceRoot && relativePath
      ? resolveWorkspaceFilePath(workspaceRoot, relativePath)
      : undefined;
  if (!fullPath && !relativePath) return null;
  return {
    ...(fullPath ? { fullPath } : {}),
    ...(relativePath ? { relativePath } : {}),
  };
}

export function fileChipMenu(
  target: FileChipTarget,
  resolve: MessageResolver = mSource,
  resolveLibraryKind?: (mimeType: string) => "image" | "video" | null,
  /** Whether a turn of the thread changed the file, so its diff can open at it. */
  canOpenInDiff = false,
  /** Whether the session may read host files; without it nothing can be saved. */
  canReadFiles = true,
): MarkdownFileContextMenu {
  // Only the type is read here, and it is the same for whichever thread or folder owns the file.
  const mimeType = canReadFiles ? fileLinkDownload({ ...target, cwd: "" })?.mimeType : undefined;
  const libraryKind = mimeType ? (resolveLibraryKind?.(mimeType) ?? null) : null;
  return {
    title: target.fullPath ?? target.relativePath ?? "",
    actions: [
      ...(canOpenInDiff ? [{ id: "open-in-diff", title: resolve(msg("Open diff")) }] : []),
      ...(target.fullPath ? [{ id: "copy-full-path", title: resolve(msg("Copy full path")) }] : []),
      ...(target.relativePath
        ? [{ id: "copy-relative-path", title: resolve(msg("Copy relative path")) }]
        : []),
      { id: "open-file", title: resolve(msg("Open in file viewer")) },
      ...(libraryKind !== null
        ? [
            {
              id: "save-to-library",
              title:
                libraryKind === "video" ? resolve(msg("Save video")) : resolve(msg("Save image")),
            },
          ]
        : []),
      ...(mimeType
        ? [
            {
              id: "save",
              title:
                libraryKind !== null
                  ? resolve(msg({ context: "verb, opens the system share sheet" })`Share`)
                  : resolve(msg("Save or share")),
            },
          ]
        : []),
    ],
  };
}
