import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  swarmDraftKey,
  swarmPostDraftBlock,
  swarmUploadPickBlock,
  type SwarmUploadPick,
  withSwarmToken,
} from "@t3tools/client-runtime/state/swarmPosts";
import { swarmFailureMessage, swarmPostFailureMessage } from "@t3tools/client-runtime/state/swarms";
import { isSwarmError, SWARM_POST_MAX_FILES, type Swarm } from "@t3tools/contracts/swarm";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { useRef, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import {
  addPastedImages,
  attachmentSendBlockReason,
  draftImportsPending,
  pickDraftAttachments,
  previewDraftAttachments,
  readDraftAttachments,
  removeDraftAttachment,
  uploadAttachmentsForSend,
  useAttachmentUploadStatuses,
  useDraftAttachments,
  useDraftImportsPending,
} from "../../state/composerAttachments.ts";
import {
  composerDraftsAtom,
  readComposerDraft,
  setComposerDraftText,
  useComposerDraftsReady,
} from "../../state/composerDrafts.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { swarmsPost } from "../../state/swarms.ts";
import { useBottomInset } from "../../ui/bottomInsets.ts";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert } from "../../ui/uikit.ts";
import { CommentComposer } from "../forge/ForgeUI.tsx";
import { AttachButton, AttachmentStrip } from "../thread/AttachmentStrip.tsx";

/** The post a new one answers. */
export interface SwarmReplyTarget {
  readonly number: number;
  /** An agent's handle, or how the forum names the person who wrote the post. */
  readonly author: string;
}

const BUTTON = 40;
const NO_QUEUED = [] as const;
const ONE_MORE_FILE = { name: "", sizeBytes: 0, image: false };
const NONE_QUEUED = () => 0;
const ignore = () => undefined;
const WAIT_FOR_FILES = msg("Wait for the files to be added.");
const uploadBlock = (picked: ReadonlyArray<SwarmUploadPick>, held: number) =>
  swarmUploadPickBlock({ picked, held }, mNow);

/** Puts `token` (`#12`, `claim 7`, `@ada`) at the end of a swarm's unsent post. */
export function addSwarmDraftToken(environmentId: EnvironmentId, swarmId: string, token: string) {
  const key = swarmDraftKey(environmentId, swarmId);
  setComposerDraftText(key, withSwarmToken(readComposerDraft(key).text, token));
}

/**
 * Where a person posts to a swarm. The text lives in the composer draft store, so it outlives the
 * screen and takes tokens from a post's Cite and a claim's "Cite in forum"; the files wait in the
 * draft attachment store, which uploads them while the person types.
 */
export function SwarmComposer(props: {
  readonly environmentId: EnvironmentId;
  readonly swarm: Pick<Swarm, "id" | "members">;
  /** The swarm is running and this client may post. */
  readonly writable: boolean;
  /** The server keeps uploads on posts. */
  readonly attach: boolean;
  readonly replyTo: SwarmReplyTarget | null;
  readonly onClearReply: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const bottomInset = useBottomInset();
  const { environmentId, swarm, writable, replyTo } = props;
  const key = swarmDraftKey(environmentId, swarm.id);
  const ready = useComposerDraftsReady();
  const text = useAtomValue(composerDraftsAtom, (drafts) => drafts[key]?.text ?? "");
  const attachments = useDraftAttachments(key);
  const statuses = useAttachmentUploadStatuses();
  const supportsFiles = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.fileAttachments !== undefined,
  );
  const [sending, setSending] = useState(false);
  const [pasting, setPasting] = useState(false);
  const pastingRef = useRef(false);
  // A picker or a paste goes away before its files have been copied into the draft.
  const importing = useDraftImportsPending(key) || pasting;
  const hint = importing
    ? m(WAIT_FOR_FILES)
    : swarmPostDraftBlock({ body: text, uploads: attachments.length, uploading: false }, m)
        ?.message;
  const mentionable = swarm.members.filter((member) => member.state !== "missing");

  const pick = (source: "media" | "camera" | "files") => {
    const full = uploadBlock([ONE_MORE_FILE], readDraftAttachments(key).length);
    if (full !== null) {
      alert(
        source === "files"
          ? mNow(msg("Could not attach file"))
          : mNow(msg("Could not attach photo or video")),
        full,
      );
      return;
    }
    void pickDraftAttachments({
      key,
      environmentId,
      source,
      readExistingCount: NONE_QUEUED,
      limit: SWARM_POST_MAX_FILES,
      check: uploadBlock,
    });
  };

  const pasteImages = (
    fileURLs: ReadonlyArray<string>,
    loading: boolean,
    providerFailed: boolean,
  ) => {
    if (writable && (fileURLs.length > 0 || providerFailed)) {
      void addPastedImages({
        key,
        environmentId,
        existingCount: 0,
        fileURLs,
        providerFailed,
        onFailure: ignore,
        check: uploadBlock,
      });
    }
    pastingRef.current = loading;
    setPasting(loading);
  };

  const post = async (body: string) => {
    // A keyboard send can arrive before React has drawn the hold for an import that just began.
    if (pastingRef.current || draftImportsPending(key)) return mNow(WAIT_FOR_FILES);
    const files = readDraftAttachments(key);
    const blocked =
      swarmPostDraftBlock({ body, uploads: files.length, uploading: false }, mNow)?.message ??
      attachmentSendBlockReason(environmentId, files, statuses, mNow);
    if (blocked != null) return blocked;
    setSending(true);
    // Joins the uploads that began when the files were picked.
    const uploaded = await uploadAttachmentsForSend(environmentId, files);
    if (uploaded._tag === "Failed") {
      setSending(false);
      return uploaded.message;
    }
    const result = await runAtomCommand(
      appAtomRegistry,
      swarmsPost,
      {
        environmentId,
        input: {
          swarmId: swarm.id,
          body,
          creationSource: "mobile",
          ...(replyTo === null ? {} : { replyTo: replyTo.number }),
          ...(uploaded.references.length === 0 ? {} : { uploads: uploaded.references }),
        },
      },
      { reportFailure: false },
    );
    setSending(false);
    if (result._tag === "Success") {
      for (const file of files) removeDraftAttachment(key, environmentId, file.id);
      props.onClearReply();
      return null;
    }
    const failure = squashAtomCommandFailure(result);
    return isSwarmError(failure)
      ? swarmFailureMessage(failure, mNow)
      : (swarmPostFailureMessage(failure, mNow) ?? mNow(msg("Could not post to the swarm")));
  };

  return (
    <CommentComposer
      // Mounts again with the saved draft once the drafts file is read.
      key={ready ? "ready" : "loading"}
      placeholder={m(msg("Message the swarm. Write @handle to address one agent."))}
      bottomInset={bottomInset}
      disabled={!writable}
      sendBlocked={importing}
      text={text}
      onChangeText={(next) => setComposerDraftText(key, next)}
      onSend={post}
      {...(props.attach ? { onPasteImages: pasteImages } : {})}
      banner={
        replyTo === null ? null : (
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
              minHeight: 36,
              paddingLeft: 16,
              paddingRight: 16,
            }}
            style={{ background: theme.groupedCard, cornerRadius: 18 }}
          >
            <Text fontSize={13} color={theme.secondary} numberOfLines={1} layout={{ flex: 1 }}>
              {m(msg`Replying to #${{ number: replyTo.number }} by ${{ author: replyTo.author }}`)}
            </Text>
            <Pressable onPress={props.onClearReply}>
              <Text fontSize={13} fontWeight="medium" color={theme.primaryText}>
                {m(msg("Cancel reply"))}
              </Text>
            </Pressable>
          </View>
        )
      }
      above={
        attachments.length === 0 && hint == null ? null : (
          <View
            layout={{
              gap: 8,
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 10,
              paddingBottom: 10,
            }}
            style={{ background: theme.groupedCard, cornerRadius: 18 }}
          >
            <AttachmentStrip
              environmentId={environmentId}
              attachments={attachments}
              queued={NO_QUEUED}
              enabled={writable && !sending}
              onRemove={(id) => removeDraftAttachment(key, environmentId, id)}
              onRemoveQueued={ignore}
              onPreview={(id) => previewDraftAttachments(attachments, id)}
              onPreviewQueued={ignore}
            />
            {hint == null ? null : (
              <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
                {hint}
              </Text>
            )}
          </View>
        )
      }
      leading={
        <View layout={{ flexDirection: "row", alignItems: "center" }}>
          {props.attach ? (
            <AttachButton
              size={BUTTON}
              enabled={writable && !sending}
              supportsFiles={supportsFiles}
              onPick={pick}
            />
          ) : null}
          <View
            layout={{ width: 32, height: BUTTON, justifyContent: "center", alignItems: "center" }}
          >
            <Icon
              name="at"
              size={18}
              color={writable && mentionable.length > 0 ? theme.foreground : theme.tertiary}
            />
            {writable && mentionable.length > 0 ? (
              <MenuOverlay
                accessibilityTitle={m(msg("Mention an agent"))}
                items={mentionable.map((member) => ({
                  id: member.handle,
                  title: `@${member.handle}`,
                  group: "",
                  on: false,
                }))}
                onSelect={(handle) => addSwarmDraftToken(environmentId, swarm.id, `@${handle}`)}
              />
            ) : null}
          </View>
        </View>
      }
    />
  );
}
