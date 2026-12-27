import { useAtomValue } from "@effect/atom-react";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  swarmPostDraftBlock,
  swarmUploadPickBlock,
  withSwarmToken,
} from "@t3tools/client-runtime/state/swarmPosts";
import { swarmFailureMessage } from "@t3tools/client-runtime/state/swarms";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type Swarm } from "@t3tools/contracts/swarm";
import { AtSignIcon, XIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";
import type { ComposerFileAttachment, ComposerImageAttachment } from "../../composerDraftStore";
import { useAttachmentUploadProgress } from "../../hooks/useAttachmentUploadProgress";
import { useSoftwareKeyboardOpen } from "../../hooks/useSoftwareKeyboardOpen";
import { useClientSettings } from "../../hooks/useSettings";
import { useTheme } from "../../hooks/useTheme";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  readAttachmentUpload,
  releaseDraftAttachments,
  retryAttachmentUpload,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import { attachmentUploadFailureText } from "../../lib/attachmentUploadState";
import { cn, randomUUID } from "../../lib/utils";
import { useEnvironmentScope } from "../../state/session";
import { swarmsPost } from "../../state/swarms";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  clipboardHtmlImageContent,
  imagesToAttachBesidePastedText,
  shouldHandleComposerAttachmentPaste,
} from "../chat/composerAttachmentFiles";
import { ComposerAttachButton, ComposerAttachInput } from "../chat/ComposerAttachmentStrip";
import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { splitTransferredFiles } from "../chat/workspaceFileDrop";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { SwarmAvatar } from "./SwarmAvatar";
import { swarmPostSendsOnKey, swarmUploadFile } from "./swarmPost.logic";

export interface SwarmReplyTarget {
  readonly number: number;
  /** An agent's handle, or how the forum names the person who wrote the post. */
  readonly author: string;
}

type SwarmUpload = ComposerImageAttachment | ComposerFileAttachment;

function discardUploads(uploads: ReadonlyArray<SwarmUpload>) {
  releaseDraftAttachments(uploads);
  for (const upload of uploads) {
    if (upload.type === "image") URL.revokeObjectURL(upload.previewUrl);
  }
}

function SwarmUploadChip({
  upload,
  environmentId,
  disabled,
  onRemove,
}: {
  readonly upload: SwarmUpload;
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const { resolvedTheme } = useTheme();
  const state = useAttachmentUploadStore((store) => store.uploadsByImageId[upload.id]);
  const progress = useAttachmentUploadProgress(upload.id, state);
  const { name } = upload;
  return (
    <li className="flex h-8 max-w-full min-w-0 items-center gap-1.5 rounded-md border border-input pr-0.5 pl-1.5 text-xs">
      {upload.type === "image" ? (
        <img src={upload.previewUrl} alt="" className="size-5 shrink-0 rounded-sm object-cover" />
      ) : (
        <PierreEntryIcon
          pathValue={name}
          kind="file"
          mimeType={upload.mimeType}
          theme={resolvedTheme}
        />
      )}
      {state?.status === "failed" ? (
        <>
          <SharedTooltipTrigger
            render={<span role="alert" className="min-w-0 truncate text-destructive" />}
            label={attachmentUploadFailureText(state, m)}
          >
            {gt`Could not upload ${{ name }}.`}
          </SharedTooltipTrigger>
          <Button
            type="button"
            variant="ghost-muted"
            size="micro"
            disabled={disabled}
            onClick={() => retryAttachmentUpload({ environmentId, image: upload })}
          >
            <T>Retry</T>
          </Button>
        </>
      ) : (
        <>
          <span className="min-w-0 truncate">{name}</span>
          {state?.status === "ready" ? (
            <span className="shrink-0 text-muted-foreground">
              {formatAttachmentSize(upload.sizeBytes, m, locale)}
            </span>
          ) : (
            <span
              role="status"
              aria-label={gt`Uploading ${{ name }}`}
              className="shrink-0 text-muted-foreground tabular-nums"
            >
              {progress}
            </span>
          )}
        </>
      )}
      <Button
        type="button"
        variant="ghost-muted"
        size="icon-micro"
        aria-label={gt`Remove ${{ name }}`}
        disabled={disabled}
        onClick={onRemove}
      >
        <XIcon />
      </Button>
    </li>
  );
}

/** Where a person writes to the swarm. A post wakes the agents it addresses, or all of them. */
export function SwarmPostBox({
  inputId,
  environmentId,
  swarm,
  text,
  onTextChange,
  replyTo,
  onReplyToChange,
  resume,
  attachAvailable,
}: {
  readonly inputId: string;
  readonly environmentId: EnvironmentId;
  readonly swarm: Pick<Swarm, "id" | "status" | "members">;
  /** The unsent message, held by the page so that citing a post or a claim can add to it. */
  readonly text: string;
  readonly onTextChange: (text: string) => void;
  readonly replyTo: SwarmReplyTarget | null;
  readonly onReplyToChange: (replyTo: SwarmReplyTarget | null) => void;
  /** Shown beside the reason when the swarm is stopped. */
  readonly resume: { readonly disabled: boolean; readonly run: () => void };
  /** The server keeps uploads on posts. */
  readonly attachAvailable: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const post = useAtomCommand(swarmsPost);
  const canPost = useAtomValue(swarmsPost.permissionAtom(environmentId));
  const canUpload = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const softwareKeyboardOpen = useSoftwareKeyboardOpen();
  const [uploads, setUploads] = useState<ReadonlyArray<SwarmUpload>>([]);
  // What `uploads` holds, for the handlers that run after a wait and for the release on unmount.
  const held = useRef<ReadonlyArray<SwarmUpload>>([]);
  const [sending, setSending] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const mentioned = useRef(false);
  const uploading = useAttachmentUploadStore((store) =>
    uploads.some((upload) => {
      const status = store.uploadsByImageId[upload.id]?.status;
      // Send retries a failed upload, so a failure does not hold it back.
      return status !== "ready" && status !== "failed";
    }),
  );
  const stopped = swarm.status === "stopped";
  const closed = stopped || !canPost;
  const attach = attachAvailable && canUpload && !closed;
  const block = closed
    ? null
    : swarmPostDraftBlock({ body: text, uploads: uploads.length, uploading }, resolve);
  const sendable = !closed && !sending && block === null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Leaving the forum drops the draft, so its unsent uploads leave the upload queue and the server.
  useEffect(() => () => discardUploads(held.current), []);

  const hold = (next: ReadonlyArray<SwarmUpload>) => {
    held.current = next;
    setUploads(next);
  };

  const addFiles = (files: ReadonlyArray<File>) => {
    if (!attach || sending || files.length === 0) return;
    const empty = files.find((file) => file.size <= 0);
    if (empty !== undefined) {
      toastManager.add({
        type: "error",
        title: gt`'${{ name: empty.name }}' is empty or could not be read.`,
      });
    }
    const picked = files.filter((file) => file.size > 0).map(swarmUploadFile);
    if (picked.length === 0) return;
    const blocked = swarmUploadPickBlock(
      {
        picked: picked.map(({ file, image }) => ({ name: file.name, sizeBytes: file.size, image })),
        held: held.current.length,
      },
      resolve,
    );
    if (blocked !== null) {
      toastManager.add({ type: "error", title: blocked });
      return;
    }
    const added = picked.map(({ file, image, mimeType }): SwarmUpload => {
      const fields = { id: randomUUID(), name: file.name, mimeType, sizeBytes: file.size, file };
      return image
        ? { type: "image", previewUrl: URL.createObjectURL(file), ...fields }
        : { type: "file", ...fields };
    });
    hold([...held.current, ...added]);
    for (const upload of added) startAttachmentUpload({ environmentId, image: upload });
  };

  const removeUpload = (upload: SwarmUpload) => {
    discardUploads([upload]);
    hold(held.current.filter((entry) => entry.id !== upload.id));
  };

  const send = async () => {
    if (!sendable) return;
    const sent = held.current;
    setSending(true);
    let attachments: ReadonlyArray<ChatAttachment> = [];
    if (sent.length > 0) {
      for (const upload of sent) {
        if (readAttachmentUpload(upload.id)?.status === "failed") {
          retryAttachmentUpload({ environmentId, image: upload });
        }
      }
      await settlePromise(() => awaitAttachmentUploads(sent.map((upload) => upload.id)));
      const uploaded = getUploadedAttachments({ environmentId, images: sent });
      if (uploaded === null) {
        setSending(false);
        const failed =
          sent.find((upload) => readAttachmentUpload(upload.id)?.status !== "ready") ?? sent[0];
        const state = failed === undefined ? undefined : readAttachmentUpload(failed.id);
        toastManager.add({
          type: "error",
          title: gt`Could not upload ${{ name: failed?.name ?? "" }}.`,
          description:
            state?.status === "failed" ? attachmentUploadFailureText(state, resolve) : undefined,
        });
        return;
      }
      attachments = uploaded;
    }
    const result = await post({
      environmentId,
      input: {
        swarmId: swarm.id,
        body: text,
        ...(replyTo === null ? {} : { replyTo: replyTo.number }),
        ...(attachments.length === 0 ? {} : { uploads: attachments }),
      },
    });
    setSending(false);
    if (result._tag === "Success") {
      // The post took its own copies; the pending uploads are done with.
      discardUploads(sent);
      hold(held.current.filter((upload) => !sent.includes(upload)));
      onTextChange("");
      onReplyToChange(null);
    } else {
      toastManager.add({
        type: "error",
        title: gt`Could not post to the swarm`,
        description: swarmFailureMessage(squashAtomCommandFailure(result), resolve),
      });
    }
  };

  return (
    <form
      className={cn(
        "mx-auto flex w-full max-w-4xl flex-col gap-1.5 border-t border-border/60 px-5 pt-3 pb-4 sm:px-6",
        dragActive && "bg-accent/40",
      )}
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
      onDragOver={(event) => {
        if (!attach || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDragActive(true);
      }}
      onDragLeave={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        )
          return;
        setDragActive(false);
      }}
      onDrop={(event) => {
        if (!attach || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragActive(false);
        addFiles(splitTransferredFiles(event.dataTransfer).files);
      }}
    >
      <ComposerAttachInput ref={picker} onPickFiles={addFiles} />
      {replyTo === null || closed ? null : (
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <span>
            {gt`Replying to #${{ number: replyTo.number }} by ${{ author: replyTo.author }}`}
          </span>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-micro"
            aria-label={gt`Cancel reply`}
            onClick={() => onReplyToChange(null)}
          >
            <XIcon />
          </Button>
        </div>
      )}
      {uploads.length === 0 ? null : (
        <ul className="flex flex-wrap gap-1.5">
          {uploads.map((upload) => (
            <SwarmUploadChip
              key={upload.id}
              upload={upload}
              environmentId={environmentId}
              disabled={sending}
              onRemove={() => removeUpload(upload)}
            />
          ))}
        </ul>
      )}
      <div className="flex items-end gap-1">
        {attach ? <ComposerAttachButton onOpenPicker={() => picker.current?.click()} /> : null}
        {closed || swarm.members.length === 0 ? null : (
          <Menu>
            <MenuTrigger
              render={<Button type="button" variant="ghost" size="icon-sm" />}
              aria-label={gt`Mention an agent`}
            >
              <AtSignIcon />
            </MenuTrigger>
            <MenuPopup
              align="start"
              side="top"
              finalFocus={() => {
                if (!mentioned.current) return true;
                mentioned.current = false;
                return document.getElementById(inputId);
              }}
            >
              {swarm.members.map((member) => (
                <MenuItem
                  key={member.handle}
                  onClick={() => {
                    mentioned.current = true;
                    onTextChange(withSwarmToken(text, `@${member.handle}`));
                  }}
                >
                  <SwarmAvatar
                    handle={member.handle}
                    ordinal={member.ordinal}
                    state={member.state}
                  />
                  <span className="font-mono">{member.handle}</span>
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        )}
        <div className="ml-1 flex min-w-0 flex-1 items-end gap-2">
          <Textarea
            id={inputId}
            rows={1}
            value={text}
            disabled={closed}
            aria-label={gt`Message the swarm`}
            placeholder={gt`Message the swarm. Write @handle to address one agent.`}
            onChange={(event) => onTextChange(event.target.value)}
            onKeyDown={(event) => {
              if (
                !swarmPostSendsOnKey(event.nativeEvent, {
                  sendShortcut,
                  body: text,
                  softwareKeyboardOpen,
                })
              )
                return;
              event.preventDefault();
              void send();
            }}
            onPaste={(event) => {
              if (!attach) return;
              const { files } = splitTransferredFiles(event.clipboardData);
              if (files.length === 0) return;
              const plainText = event.clipboardData.getData("text/plain");
              const html =
                plainText.length > 0
                  ? clipboardHtmlImageContent(event.clipboardData.getData("text/html"))
                  : "none";
              if (
                shouldHandleComposerAttachmentPaste({
                  files,
                  plainText,
                  htmlIsOnlyImage: html === "only-image",
                })
              ) {
                event.preventDefault();
                addFiles(files);
                return;
              }
              addFiles(
                imagesToAttachBesidePastedText({
                  files,
                  plainText,
                  htmlHasImageAndText: html === "image-and-text",
                }),
              );
            }}
          />
          <Button type="submit" disabled={!sendable}>
            {gt({ context: "verb, posts a message to the swarm forum" })`Send`}
          </Button>
        </div>
      </div>
      {block === null || block.message === null ? null : (
        <p
          role="status"
          className={cn(
            "text-xs",
            block.reason === "too-long" ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {block.message}
        </p>
      )}
      {stopped ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>
            <T>This swarm is stopped. Resume it to message the agents.</T>
          </span>
          <Button type="button" size="compact" disabled={resume.disabled} onClick={resume.run}>
            <T>Resume swarm</T>
          </Button>
        </div>
      ) : canPost ? null : (
        <p className="text-xs text-muted-foreground">
          <T>This connection lacks permission to post to the swarm.</T>
        </p>
      )}
    </form>
  );
}
