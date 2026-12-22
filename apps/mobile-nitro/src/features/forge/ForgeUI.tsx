import { msg } from "gt-i18n";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Platform } from "nitro-ui-core";
import { LiquidGlassView } from "nitro-ui-glass";
import { Text, TextInput, type TextInputRef, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { ComposerEditor, type ComposerEditorHandle } from "../../ui/ComposerEditor.tsx";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { useBottomInset } from "../../ui/bottomInsets.ts";
import { useSafeArea } from "../../ui/safeArea.ts";

/** One row of mutually exclusive filter chips. */
export function FilterChips<Value extends string>(props: {
  readonly options: ReadonlyArray<{ readonly value: Value; readonly label: string }>;
  readonly selected: Value;
  readonly onSelect: (value: Value) => void;
}) {
  const theme = useTheme();
  return (
    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {props.options.map((option) => {
        const on = option.value === props.selected;
        return (
          <Pressable
            key={option.value}
            onPress={() => props.onSelect(option.value)}
            layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
            style={{ background: on ? theme.foreground : theme.groupedCard, cornerRadius: 15 }}
          >
            <Text fontSize={14} fontWeight="semibold" color={on ? theme.screen : theme.foreground}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Badge(props: {
  readonly icon: string;
  readonly label: string;
  readonly color: string;
}) {
  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
      <Icon name={props.icon} size={12} color={props.color} />
      <Text fontSize={12} fontWeight="semibold" color={props.color}>
        {props.label}
      </Text>
    </View>
  );
}

/** A filled pill for a pull request or issue state. */
export function StatePill(props: {
  readonly icon: string;
  readonly label: string;
  readonly color: string;
}) {
  const theme = useTheme();
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        alignSelf: "flex-start",
        gap: 5,
        paddingLeft: 10,
        paddingRight: 12,
        paddingTop: 5,
        paddingBottom: 5,
      }}
      style={{ background: props.color, cornerRadius: 14 }}
    >
      <Icon name={props.icon} size={14} color={theme.primaryForeground} />
      <Text fontSize={14} fontWeight="semibold" color={theme.primaryForeground}>
        {props.label}
      </Text>
    </View>
  );
}

/** Label names on a tinted pill; colors are the host's six-digit hex when it sends one. */
export function LabelPills(props: {
  readonly labels: ReadonlyArray<{ readonly name: string; readonly color: string | null }>;
  readonly limit?: number;
}) {
  const theme = useTheme();
  const shown = props.limit === undefined ? props.labels : props.labels.slice(0, props.limit);
  if (shown.length === 0) return null;
  return (
    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {shown.map((label) => {
        const color = labelColor(label.color);
        return (
          <View
            key={label.name}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingLeft: 8,
              paddingRight: 8,
              paddingTop: 2,
              paddingBottom: 2,
            }}
            style={{ background: color ? `${color}24` : theme.groupedCard, cornerRadius: 10 }}
          >
            {color ? (
              <View
                layout={{ width: 6, height: 6 }}
                style={{ background: color, cornerRadius: 3 }}
              />
            ) : null}
            <Text fontSize={12} color={theme.secondary} numberOfLines={1} iosRenderer="label">
              {label.name}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

export function labelColor(color: string | null) {
  const hex = color?.replace(/^#/, "");
  return hex && /^[\da-f]{6}$/i.test(hex) ? `#${hex}` : null;
}

/** A centred message for empty, loading and failed lists. */
export function ListMessage(props: {
  readonly icon: string;
  readonly title: string;
  readonly detail?: string;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}) {
  const theme = useTheme();
  return (
    <View
      layout={{ paddingTop: 96, paddingLeft: 32, paddingRight: 32, alignItems: "center", gap: 8 }}
    >
      <Icon name={props.icon} size={32} color={theme.tertiary} />
      <Text fontSize={17} fontWeight="semibold" color={theme.foreground} layout={{ marginTop: 8 }}>
        {props.title}
      </Text>
      {props.detail ? (
        <Text fontSize={15} color={theme.secondary} numberOfLines={0} textAlign="center">
          {props.detail}
        </Text>
      ) : null}
      {props.actionLabel !== undefined && props.onAction !== undefined ? (
        <TextButton label={props.actionLabel} onPress={props.onAction} color={theme.primaryText} />
      ) : null}
    </View>
  );
}

/** A full-width text button, for "Load more" and the like. */
export function TextButton(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly busy?: boolean;
  readonly color?: string;
}) {
  const m = useMessages();
  const theme = useTheme();
  return (
    <Pressable
      onPress={props.onPress}
      disabled={props.busy === true}
      layout={{ alignItems: "center", paddingTop: 14, paddingBottom: 14 }}
    >
      <Text
        fontSize={15}
        fontWeight="semibold"
        color={
          props.busy === true ? theme.tertiary : (props.color ?? theme.secondaryButtonForeground)
        }
      >
        {props.busy === true ? m(msg("Loading…")) : props.label}
      </Text>
    </Pressable>
  );
}

const COMPOSER_MIN_HEIGHT = 52;
const SEND_SIZE = 40;
const INPUT_MAX_HEIGHT = 140;
const keepText = (edit: { readonly text: string }) => edit.text;

type PasteImages = (
  fileURLs: ReadonlyArray<string>,
  loading: boolean,
  providerFailed: boolean,
) => void;

// The plain input's type size, with the insets that make one line as tall as the send button.
const EDITOR_FONT_SIZE = 17;
const EDITOR_LINE_HEIGHT = 22;
const EDITOR_INSET = (SEND_SIZE - EDITOR_LINE_HEIGHT) / 2;
const NO_CHIPS = [] as const;
const ignore = () => undefined;

function setEditorText(editor: ComposerEditorHandle | null, text: string) {
  editor?.setDocument({ text, selectionStart: text.length, selectionEnd: text.length }, NO_CHIPS);
}

/**
 * The comment box's input as the chat composer's native editor, which reports pasted and dropped
 * images where the plain input cannot. It does not size itself, so its measured text sets its
 * height.
 */
function PasteEditor(props: {
  readonly placeholder: string;
  readonly disabled: boolean;
  readonly onAttach: (editor: ComposerEditorHandle) => () => void;
  readonly onChangeText: (text: string) => void;
  readonly onSubmit: () => void;
  readonly onPasteImages: PasteImages;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { uiFonts } = useAppearanceTypography();
  const sendTitle = m(msg("Send"));
  const [textHeight, setTextHeight] = useState(EDITOR_LINE_HEIGHT);
  const height = textHeight + 2 * EDITOR_INSET;
  return (
    <View
      layout={{ flex: 1, height: Math.min(INPUT_MAX_HEIGHT, height) }}
      style={{ opacity: props.disabled ? 0.5 : 1 }}
    >
      <ComposerEditor
        placeholder={props.placeholder}
        textColor={theme.foreground}
        placeholderColor={theme.secondary}
        fontSize={EDITOR_FONT_SIZE}
        font={uiFonts.regular}
        lineHeight={EDITOR_LINE_HEIGHT}
        contentInsetVertical={EDITOR_INSET}
        editable={!props.disabled}
        scrollEnabled={height > INPUT_MAX_HEIGHT}
        enterBehavior="newline"
        submitTitle={sendTitle}
        alternateSubmitTitle={sendTitle}
        textPasteThresholdBytes={0}
        maxInputChars={0}
        onAttach={(editor) => {
          const detach = props.onAttach(editor);
          return () => {
            detach();
            // A paste still being read is lost with the editor, so its owner stops waiting for it.
            props.onPasteImages([], false, false);
          };
        }}
        onChange={(state) => props.onChangeText(state.text)}
        onSelectionChange={ignore}
        onSubmit={props.onSubmit}
        onPasteImages={props.onPasteImages}
        onContentSizeChange={(_width, measured, viewWidth) =>
          // Before the editor has its width it wraps every character, so that height means nothing.
          setTextHeight(viewWidth < 3 * EDITOR_FONT_SIZE ? EDITOR_LINE_HEIGHT : measured)
        }
        layout={{ flex: 1 }}
      />
    </View>
  );
}

/**
 * A glass comment box pinned to the screen's bottom; inside a `KeyboardInset` it rides the
 * keyboard. `onSend` resolves to an error message, or null once the comment is posted.
 */
export function CommentComposer(props: {
  readonly placeholder: string;
  /** Defaults to the bottom safe area. */
  readonly bottomInset?: number;
  readonly onSend: (body: string) => Promise<string | null>;
  /** Drawn above the box, e.g. what the comment replies to. */
  readonly banner?: ReactNode;
  /** Keeps the draft but takes no typing and sends nothing. */
  readonly disabled?: boolean;
  /** Drawn inside the box before the text, e.g. an attach button. */
  readonly leading?: ReactNode;
  /** Drawn between the banner and the box, e.g. the files the comment will carry. */
  readonly above?: ReactNode;
  /**
   * With `onChangeText`, the owner keeps the draft, so it can outlive the screen and take text
   * from elsewhere. Without them the box keeps its own.
   */
  readonly text?: string;
  readonly onChangeText?: (text: string) => void;
  /** Holds the send while typing goes on, e.g. until a picked file has been copied in. */
  readonly sendBlocked?: boolean;
  /**
   * Takes images pasted or dropped into the box: the files' URLs, whether more of the same paste
   * are still being read, and whether any were lost. With it the box is the chat composer's editor.
   */
  readonly onPasteImages?: PasteImages;
}) {
  const theme = useTheme();
  const sides = useSafeArea("left", "right");
  const bottomInset = useBottomInset();
  const input = useRef<TextInputRef>(null);
  const editor = useRef<ComposerEditorHandle>(null);
  const { text, onChangeText } = props;
  const draftRef = useRef(text ?? "");
  const [ownDraft, setOwnDraft] = useState("");
  const draft = text ?? ownDraft;
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disabled = props.disabled === true;
  const canSend = draft.trim() !== "" && !sending && !disabled && props.sendBlocked !== true;
  const setDraft = (next: string) => {
    draftRef.current = next;
    if (onChangeText === undefined) setOwnDraft(next);
    else onChangeText(next);
  };

  // The native input holds its own text, so text its owner changed (a cited post, a mention) is
  // written into it, and the box takes focus for the typing that follows.
  useLayoutEffect(() => {
    if (text === undefined || text === draftRef.current) return;
    draftRef.current = text;
    input.current?.setText(text);
    setEditorText(editor.current, text);
    if (text !== "") (input.current ?? editor.current)?.focus();
  }, [text]);

  const send = () => {
    if (!canSend) return;
    const body = draft;
    setSending(true);
    setError(null);
    void props.onSend(body).then((failure) => {
      setSending(false);
      if (failure !== null) {
        setError(failure);
        return;
      }
      if (draftRef.current !== body) return;
      setDraft("");
      input.current?.setText("");
      setEditorText(editor.current, "");
      (input.current ?? editor.current)?.blur();
    });
  };

  return (
    <View
      layout={{
        position: "absolute",
        left: sides.left + 12,
        right: sides.right + 12,
        bottom: (props.bottomInset ?? bottomInset) + 8,
        gap: 6,
      }}
    >
      {error === null ? null : (
        <Text
          fontSize={13}
          color={theme.danger}
          numberOfLines={0}
          layout={{ paddingLeft: 16, paddingRight: 16 }}
        >
          {error}
        </Text>
      )}
      {props.banner}
      {props.above}
      <LiquidGlassView
        style={{
          cornerRadius: COMPOSER_MIN_HEIGHT / 2,
          ...(Platform.OS === "android"
            ? {
                background: theme.composerSurface,
                borderWidth: 1,
                borderColor: theme.composerBorder,
              }
            : {}),
        }}
        layout={{
          flexDirection: "row",
          alignItems: "flex-end",
          minHeight: COMPOSER_MIN_HEIGHT,
          paddingLeft: props.leading == null ? 14 : 6,
          paddingRight: 6,
          paddingTop: 6,
          paddingBottom: 6,
          gap: 8,
        }}
      >
        {props.leading}
        {props.onPasteImages === undefined ? (
          <TextInput
            ref={input}
            multiline
            defaultValue={draft}
            placeholder={props.placeholder}
            onTextChanged={(change) => setDraft(change.text)}
            isUserInteractionEnabled={!disabled}
            {...(disabled ? { onBeforeTextChange: keepText } : {})}
            style={{ opacity: disabled ? 0.5 : 1 }}
            layout={{
              flex: 1,
              height: undefined,
              minHeight: SEND_SIZE,
              maxHeight: INPUT_MAX_HEIGHT,
              paddingTop: 10,
              paddingBottom: 9,
            }}
          />
        ) : (
          <PasteEditor
            placeholder={props.placeholder}
            disabled={disabled}
            onAttach={(handle) => {
              editor.current = handle;
              setEditorText(handle, draftRef.current);
              return () => {
                if (editor.current === handle) editor.current = null;
              };
            }}
            onChangeText={setDraft}
            onSubmit={send}
            onPasteImages={props.onPasteImages}
          />
        )}
        <Pressable
          onPress={send}
          layout={{
            width: SEND_SIZE,
            height: SEND_SIZE,
            justifyContent: "center",
            alignItems: "center",
          }}
          style={{
            background: canSend ? theme.primary : theme.groupedCard,
            cornerRadius: SEND_SIZE / 2,
          }}
        >
          <Icon
            name={sending ? "ellipsis" : "arrow.up"}
            size={17}
            color={canSend ? theme.primaryForeground : theme.tertiary}
          />
        </Pressable>
      </LiquidGlassView>
    </View>
  );
}
