import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  swarmDraftKey,
  swarmPostDraftBlock,
  swarmUploadPickBlock,
  withSwarmToken,
} from "@t3tools/client-runtime/state/swarmPosts";
import { swarmFailureMessage } from "@t3tools/client-runtime/state/swarms";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { SWARM_POST_MAX_FILES, type Swarm } from "@t3tools/contracts/swarm";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { TextInputWrapper } from "expo-paste-input";
import { T, useGT, useMessages } from "gt-react-native";
import { useState, type RefObject } from "react";
import { Pressable, View, type TextInputInstance } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ComposerAttachmentStrip } from "../../components/ComposerAttachmentStrip";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { prepareTurnAttachments } from "../../lib/attachmentUpload";
import { cn } from "../../lib/cn";
import { composerAttachmentUploadKey } from "../../lib/composerAttachmentUploadQueue";
import {
  convertPastedImagesToAttachments,
  isComposerImageAttachment,
  pickComposerFiles,
  pickComposerMedia,
  type ComposerMediaSource,
  type DraftComposerAttachment,
} from "../../lib/composerImages";
import { useNativePaste } from "../../lib/useNativePaste";
import {
  composerAttachmentUploadsAtom,
  uploadComposerAttachmentShared,
} from "../../state/composer-attachment-uploads";
import { useEnvironmentServerConfig } from "../../state/entities";
import { loadResizeImageAttachments } from "../../state/preferences";
import { swarmBoardAvailable, swarmsPost } from "../../state/swarms";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  appendComposerDraftAttachments,
  clearComposerDraft,
  getComposerDraftSnapshot,
  releaseUnusedComposerAttachmentFiles,
  removeComposerDraftAttachment,
  setComposerDraftText,
  useComposerDraft,
} from "../../state/use-composer-drafts";
import { ComposerAttachmentButton } from "../threads/ComposerAttachmentButton";
import { useSwarmMedia } from "./SwarmMarkdown";

export interface SwarmReplyTarget {
  readonly number: number;
  /** An agent's handle, or how the forum names the person who wrote the post. */
  readonly author: string;
}

/**
 * Where a person writes to the swarm. A post wakes the agents it addresses, or all of them. The
 * unsent text and uploads live in the composer draft store, so they outlast the screens opened
 * from the forum and a claim's page can add a citation to them.
 */
export function SwarmPostBox(props: {
  readonly environmentId: EnvironmentId;
  readonly swarm: Pick<Swarm, "id" | "status" | "members">;
  readonly replyTo: SwarmReplyTarget | null;
  readonly onReplyToChange: (replyTo: SwarmReplyTarget | null) => void;
  /** The text field, so a citation added from a post can focus it. */
  readonly inputRef: RefObject<TextInputInstance | null>;
  /** Changes when a claim's page returns to the forum with a citation in the draft. */
  readonly cited?: number | undefined;
  /** Shown beside the reason when the swarm is stopped. */
  readonly resume: {
    readonly disabled: boolean;
    readonly loading: boolean;
    readonly run: () => void;
  };
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardState((state) => state.isVisible);
  const media = useSwarmMedia();
  const { environmentId, swarm, replyTo, resume, inputRef } = props;
  const key = swarmDraftKey(environmentId, swarm.id);
  const draft = useComposerDraft(key);
  const post = useAtomCommand(swarmsPost);
  const canPost = useAtomValue(swarmsPost.permissionAtom(environmentId));
  const canAttach = useAtomValue(swarmBoardAvailable(environmentId));
  const capabilities = useEnvironmentServerConfig(environmentId)?.environment.capabilities;
  const failedUpload = useAtomValue(composerAttachmentUploadsAtom, (states) =>
    draft.attachments.find(
      (attachment) =>
        states[composerAttachmentUploadKey(environmentId, attachment.id)]?.status === "failed",
    ),
  );
  const [sending, setSending] = useState(false);
  const stopped = swarm.status === "stopped";
  const closed = stopped || !canPost;
  const block = swarmPostDraftBlock(
    { body: draft.text, uploads: draft.attachments.length, uploading: false },
    resolve,
  );

  const attach = (attachments: ReadonlyArray<DraftComposerAttachment>, error: string | null) => {
    const refusal = swarmUploadPickBlock(
      {
        picked: attachments.map((attachment) => ({
          name: attachment.name,
          sizeBytes: attachment.sizeBytes,
          image: isComposerImageAttachment(attachment),
        })),
        held: getComposerDraftSnapshot(key).attachments.length,
      },
      resolve,
    );
    if (refusal !== null) {
      void releaseUnusedComposerAttachmentFiles(attachments);
      Dialog.alert(gt`Could not attach file`, refusal);
      return;
    }
    appendComposerDraftAttachments(key, attachments, { maxAttachments: SWARM_POST_MAX_FILES });
    if (error !== null) Dialog.alert(gt`Could not attach file`, error);
  };
  const pick = async (kind: ComposerMediaSource | "files") => {
    const picked = await settlePromise(async () => {
      const existingCount = getComposerDraftSnapshot(key).attachments.length;
      const resizeImages = await loadResizeImageAttachments();
      if (kind === "files") {
        const result = await pickComposerFiles({
          existingCount,
          maxBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES,
          resizeImages,
        });
        return { attachments: result.files, error: result.error };
      }
      return pickComposerMedia({
        existingCount,
        source: kind,
        maxVideoBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES,
        resizeImages,
      });
    });
    if (AsyncResult.isFailure(picked)) {
      Dialog.alert(
        gt`Could not attach file`,
        errorDisplayMessage(squashAtomCommandFailure(picked), resolve) ?? gt`Try again.`,
      );
    } else {
      attach(picked.value.attachments, picked.value.error);
    }
  };
  const paste = useNativePaste((uris) => {
    if (closed || !canAttach) return;
    void loadResizeImageAttachments()
      .then((resizeImages) => convertPastedImagesToAttachments({ uris, resizeImages }))
      .then((result) => attach(result.attachments, result.error))
      .catch((error) =>
        Dialog.alert(
          gt`Could not paste image`,
          errorDisplayMessage(error, resolve) ?? gt`Try again.`,
        ),
      );
  });

  const send = async () => {
    const sent = getComposerDraftSnapshot(key);
    setSending(true);
    // Waits for the uploads the draft's files already started, and starts the ones that did not.
    const prepared = await settlePromise(() =>
      Effect.runPromise(
        prepareTurnAttachments({
          environmentId,
          attachments: sent.attachments,
          supportsImageUploads: true,
          uploadAttachment: (attachment) =>
            uploadComposerAttachmentShared(environmentId, attachment),
        }),
      ),
    );
    if (AsyncResult.isFailure(prepared)) {
      setSending(false);
      Dialog.alert(
        gt`Could not post to the swarm`,
        errorDisplayMessage(squashAtomCommandFailure(prepared), resolve) ?? undefined,
      );
      return;
    }
    if (prepared.value.status !== "ready") {
      setSending(false);
      return;
    }
    const uploads = prepared.value.attachments.flatMap((attachment) =>
      "dataUrl" in attachment ? [] : [attachment],
    );
    const result = await post({
      environmentId,
      input: {
        swarmId: swarm.id,
        body: sent.text.trim(),
        creationSource: "mobile",
        ...(replyTo === null ? {} : { replyTo: replyTo.number }),
        ...(uploads.length === 0 ? {} : { uploads }),
      },
    });
    setSending(false);
    if (result._tag === "Success") {
      clearComposerDraft(key);
      props.onReplyToChange(null);
    } else {
      Dialog.alert(
        gt`Could not post to the swarm`,
        swarmFailureMessage(squashAtomCommandFailure(result), resolve),
      );
    }
  };

  return (
    <View
      className="gap-2 border-t border-border bg-screen px-4 pt-2"
      style={{ paddingBottom: keyboardVisible ? 8 : Math.max(insets.bottom, 12) }}
    >
      {replyTo === null || closed ? null : (
        <View className="flex-row items-center gap-3">
          <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
            {gt`Replying to #${{ number: replyTo.number }} by ${{ author: replyTo.author }}`}
          </Text>
          <Pressable
            accessibilityRole="button"
            hitSlop={10}
            className="active:opacity-60"
            onPress={() => props.onReplyToChange(null)}
          >
            <Text className="font-t3-medium text-xs text-primary">{gt`Cancel reply`}</Text>
          </Pressable>
        </View>
      )}
      <ComposerAttachmentStrip
        environmentId={environmentId}
        attachments={draft.attachments}
        onRemove={(id) => {
          if (!sending) removeComposerDraftAttachment(key, id);
        }}
        onPressPreview={media.openFile}
        onPressVideo={(attachment, sourceIdentifier) =>
          media.openVideo({ type: "local", attachment, sourceIdentifier })
        }
        onPressDocument={(attachment) =>
          navigation.dispatch(
            StackActions.push("NewTaskAttachment", {
              environmentId: String(environmentId),
              attachmentId: attachment.id,
              name: attachment.name,
              mimeType: attachment.mimeType,
              sizeBytes: String(attachment.sizeBytes),
              draftKey: key,
              addEntries: "0",
            }),
          )
        }
      />
      {failedUpload === undefined ? null : (
        <Text className="text-xs text-danger-foreground">
          {gt`Could not upload ${{ name: failedUpload.name }}.`}
        </Text>
      )}
      {block === null || block.message === null ? null : (
        <Text className="text-xs text-foreground-muted">{block.message}</Text>
      )}
      <View className="flex-row items-end gap-1">
        {canAttach ? (
          <ComposerAttachmentButton
            disabled={closed || sending}
            supportsFiles={capabilities?.fileAttachments !== undefined}
            onPickMedia={pick}
            onPickFiles={() => pick("files")}
          />
        ) : null}
        {closed || sending || swarm.members.length === 0 ? null : (
          <Menu
            accessible
            accessibilityLabel={gt`Mention an agent`}
            accessibilityRole="button"
            actions={swarm.members.map((member) => ({
              id: member.handle,
              title: `@${member.handle}`,
            }))}
            onPressAction={({ nativeEvent }) => {
              setComposerDraftText(
                key,
                withSwarmToken(getComposerDraftSnapshot(key).text, `@${nativeEvent.event}`),
              );
              inputRef.current?.focus();
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Mention an agent`}
              className="size-[44px] shrink-0 items-center justify-center rounded-full active:opacity-70"
            >
              <Text className="font-t3-medium text-lg text-foreground-muted">@</Text>
            </Pressable>
          </Menu>
        )}
        <View className="min-w-0 flex-1">
          <TextInputWrapper onPaste={paste}>
            <TextInput
              // A new field takes the keyboard once the forum is back on screen: focusing the old
              // one from the claim's page would ask a view that is not in a window yet.
              key={props.cited}
              autoFocus={props.cited !== undefined}
              ref={inputRef}
              accessibilityLabel={gt`Message the swarm`}
              multiline
              placeholder={gt`Message the swarm. Write @handle to address one agent.`}
              placeholderTextColorClassName="accent-foreground-muted"
              value={draft.text}
              onChangeText={(text) => setComposerDraftText(key, text)}
              editable={!closed && !sending}
              className={cn(
                "max-h-36 min-h-11 rounded-2xl border border-border px-4 py-2.5 text-base text-foreground",
                closed && "opacity-50",
              )}
            />
          </TextInputWrapper>
        </View>
        <View className="pl-1">
          <Button
            label={gt({ context: "verb, posts a message to the swarm forum" })`Send`}
            tone="contrast"
            disabled={closed || sending || block !== null || failedUpload !== undefined}
            loading={sending}
            onPress={() => void send()}
          />
        </View>
      </View>
      {stopped ? (
        <View className="flex-row flex-wrap items-center gap-2">
          <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
            <T>This swarm is stopped. Resume it to message the agents.</T>
          </Text>
          <Button
            label={gt`Resume swarm`}
            tone="primary"
            size="compact"
            disabled={resume.disabled}
            loading={resume.loading}
            onPress={resume.run}
          />
        </View>
      ) : canPost ? null : (
        <Text className="text-xs text-foreground-muted">
          <T>This connection lacks permission to post to the swarm.</T>
        </Text>
      )}
    </View>
  );
}
