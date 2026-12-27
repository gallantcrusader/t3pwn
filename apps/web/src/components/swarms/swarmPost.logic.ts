import { isProviderSendTurnSupportedImageMimeType } from "@t3tools/contracts/chatAttachment";
import { type ClientSettings } from "@t3tools/contracts/settings";
import { composerRequiresModifier } from "@t3tools/client-runtime/composer-shortcut-context";
import {
  classifyComposerAttachmentFile,
  composerFileAttachmentMimeType,
  normalizeComposerImageFileMimeType,
} from "../chat/composerAttachmentFiles";

/** Whether a key press in the forum's message box sends the post, by the chat composer's rules. */
export function swarmPostSendsOnKey(
  event: Pick<
    KeyboardEvent,
    "key" | "shiftKey" | "altKey" | "metaKey" | "ctrlKey" | "repeat" | "isComposing" | "keyCode"
  >,
  options: {
    readonly sendShortcut: ClientSettings["sendShortcut"];
    readonly body: string;
    readonly softwareKeyboardOpen: boolean;
  },
): boolean {
  // Some IMEs confirm a composition with an Enter that reports keyCode 229 but not isComposing.
  if (event.key !== "Enter" || event.isComposing || event.keyCode === 229 || event.repeat)
    return false;
  if (event.shiftKey || event.altKey) return false;
  const modified = event.metaKey || event.ctrlKey;
  // An on-screen keyboard's Enter is a new line; its send is the button.
  if (options.softwareKeyboardOpen && !modified) return false;
  return modified || !composerRequiresModifier(options.sendShortcut, options.body);
}

/**
 * How the forum uploads a picked file. It has no chat intake to convert pictures, so only a gif,
 * jpeg, png or webp goes as an image attachment; any other picture goes as a file.
 */
export function swarmUploadFile(file: File): {
  readonly image: boolean;
  readonly file: File;
  readonly mimeType: string;
} {
  if (classifyComposerAttachmentFile(file) === "image") {
    const normalized = normalizeComposerImageFileMimeType(file);
    if (isProviderSendTurnSupportedImageMimeType(normalized.type)) {
      return { image: true, file: normalized, mimeType: normalized.type };
    }
  }
  return { image: false, file, mimeType: composerFileAttachmentMimeType(file) };
}
