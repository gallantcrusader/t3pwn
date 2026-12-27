import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  swarmBoardActorName,
  swarmBoardColumnHint,
  swarmBoardColumnLabel,
  swarmBoardMoveBlock,
  swarmEvidenceDraftInput,
  swarmEvidenceMarkdown,
  type SwarmEvidenceDraft,
  type SwarmEvidenceSource,
} from "@t3tools/client-runtime/state/swarmBoard";
import {
  swarmAuthorWorkspace,
  swarmDraftKey,
  withSwarmToken,
} from "@t3tools/client-runtime/state/swarmPosts";
import { swarmFailureMessage } from "@t3tools/client-runtime/state/swarms";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isSwarmError,
  SwarmId,
  type SwarmBoardActor,
  type SwarmBoardClaimDetail,
  type SwarmBoardColumn,
  type SwarmBoardEvidence,
  type SwarmBoardStance,
} from "@t3tools/contracts/swarm";
import { T, useGT, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { useEnvironmentQuery } from "../../state/query";
import {
  swarmsBoardClaim,
  swarmsBoardDelete,
  swarmsBoardWrite,
  swarmsPost,
} from "../../state/swarms";
import { useAtomCommand } from "../../state/use-atom-command";
import { getComposerDraftSnapshot, setComposerDraftText } from "../../state/use-composer-drafts";
import { SwarmClaimChecks, SwarmColumnSwitch } from "./SwarmBoard";
import { SwarmMarkdown, SwarmMediaHost } from "./SwarmMarkdown";
import { SwarmPostChip, useSwarmScene } from "./SwarmPostExtras";

export type SwarmClaimParams = {
  readonly environmentId: string;
  readonly swarmId: string;
  readonly claim: number;
  /** A post to offer as evidence: "Add to board" opens the claim with it filled in. */
  readonly evidencePost?: number;
};

type Scene = ReturnType<typeof useSwarmScene>;

const INPUT_CLASS_NAME = "min-h-11 px-4 py-2.5 text-base text-foreground";

/** An agent's handle, or a person as the forum names one. Always its own element. */
function ActorName(props: { readonly actor: SwarmBoardActor; readonly sessionId: string | null }) {
  const m = useMessages();
  return (
    <Text className="font-t3-medium text-xs text-foreground">
      {swarmBoardActorName(props.actor, props.sessionId, m)}
    </Text>
  );
}

function EvidenceItem(props: {
  readonly environmentId: EnvironmentId;
  readonly swarmId: SwarmId;
  readonly evidence: SwarmBoardEvidence;
  readonly scene: Scene;
  readonly separated: boolean;
  /** Null when this client may not remove evidence. */
  readonly onRemove: (() => void) | null;
  readonly removing: boolean;
}) {
  const gt = useGT();
  const { environmentId, evidence, scene } = props;
  const members = scene.forum?.swarm.members ?? [];
  return (
    <View className={cn("gap-1.5 px-4 py-3", props.separated && "border-t border-border-subtle")}>
      <SwarmMarkdown
        environmentId={environmentId}
        markdown={swarmEvidenceMarkdown(evidence, [
          ...members.map((member) => member.root),
          scene.projectRoot,
        ])}
        workspace={swarmAuthorWorkspace(evidence.by.handle, { members }, scene.projectRoot)}
      />
      {evidence.post === null ? null : (
        <View className="flex-row">
          <SwarmPostChip
            environmentId={environmentId}
            swarmId={props.swarmId}
            number={evidence.post}
            posts={scene.forum?.posts ?? []}
            sessionId={scene.sessionId}
          />
        </View>
      )}
      <View className="flex-row flex-wrap items-center gap-2">
        <ActorName actor={evidence.by} sessionId={scene.sessionId} />
        <Text className="text-xs text-foreground-muted">
          <RelativeTime timestamp={evidence.createdAt} />
        </Text>
        {evidence.unanswered ? (
          <Text className="font-t3-medium text-xs text-danger-foreground">
            <T>New since last check</T>
          </Text>
        ) : null}
        {props.onRemove === null ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Remove evidence`}
            disabled={props.removing}
            hitSlop={10}
            className="ml-auto active:opacity-60 disabled:opacity-40"
            onPress={props.onRemove}
          >
            <Text className="font-t3-medium text-xs text-danger-foreground">
              {gt({ context: "verb, takes one evidence item off a claim" })`Remove`}
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

/** One line of a claim's history: who, what changed, why, when. Never a built sentence. */
function HistoryRow(props: {
  readonly by: SwarmBoardActor;
  readonly at: string;
  readonly sessionId: string | null;
  readonly separated: boolean;
  /** What a move gave as its reason. The claim being added has none. */
  readonly reason?: string | undefined;
  /** What changed: `Added`, two column labels and an arrow, or `Re-checked` and a column. */
  readonly children: ReactNode;
}) {
  return (
    <View className={cn("gap-1 px-4 py-3", props.separated && "border-t border-border-subtle")}>
      <View className="flex-row flex-wrap items-center gap-2">
        <ActorName actor={props.by} sessionId={props.sessionId} />
        {props.children}
        <Text className="text-xs text-foreground-muted">
          <RelativeTime timestamp={props.at} />
        </Text>
      </View>
      {props.reason === undefined ? null : (
        <Text className="text-sm text-foreground-secondary">{props.reason}</Text>
      )}
    </View>
  );
}

const EVIDENCE_SOURCES: ReadonlyArray<SwarmEvidenceSource> = ["post", "file", "url", "output"];

function ClaimDetail(props: {
  readonly environmentId: EnvironmentId;
  readonly swarmId: SwarmId;
  readonly detail: SwarmBoardClaimDetail;
  readonly evidencePost: number | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { environmentId, swarmId, detail } = props;
  const { claim } = detail;
  const scene = useSwarmScene(environmentId, swarmId);
  const write = useAtomCommand(swarmsBoardWrite);
  const remove = useAtomCommand(swarmsBoardDelete);
  const canWrite = useAtomValue(swarmsBoardWrite.permissionAtom(environmentId));
  const canDelete = useAtomValue(swarmsBoardDelete.permissionAtom(environmentId));
  const canCite =
    useAtomValue(swarmsPost.permissionAtom(environmentId)) &&
    scene.forum?.swarm.status === "running";
  /** The one change being sent. Every form waits for it. */
  const [busy, setBusy] = useState<"evidence" | "move" | "remove" | "delete" | null>(null);
  const [evidence, setEvidence] = useState<SwarmEvidenceDraft>({
    stance: "supports",
    source: "post",
    value: props.evidencePost === undefined ? "" : String(props.evidencePost),
    note: "",
  });
  const [to, setTo] = useState<SwarmBoardColumn>(claim.column);
  const [reason, setReason] = useState("");
  const evidenceInput = swarmEvidenceDraftInput(evidence).input;
  const moveBlock = swarmBoardMoveBlock(claim, to, m);

  const addEvidence = async () => {
    if (evidenceInput === null) return;
    setBusy("evidence");
    const result = await write({
      environmentId,
      input: { swarmId, claim: claim.number, evidence: [evidenceInput] },
    });
    setBusy(null);
    if (result._tag === "Success") {
      setEvidence((current) => ({ ...current, value: "", note: "" }));
    } else {
      Dialog.alert(
        gt`Could not add the evidence`,
        swarmFailureMessage(squashAtomCommandFailure(result), m),
      );
    }
  };
  const move = async () => {
    setBusy("move");
    const result = await write({
      environmentId,
      input: {
        swarmId,
        claim: claim.number,
        // The column this page shows: the server refuses the move when the claim left it.
        move: { to, reason: reason.trim(), from: claim.column },
      },
    });
    setBusy(null);
    if (result._tag === "Success") setReason("");
    else {
      Dialog.alert(
        gt`Could not move the claim`,
        swarmFailureMessage(squashAtomCommandFailure(result), m),
      );
    }
  };
  const removeEvidence = async (n: number) => {
    setBusy("remove");
    const result = await remove({
      environmentId,
      input: { swarmId, claim: claim.number, evidence: n },
    });
    setBusy(null);
    if (result._tag !== "Success") {
      Dialog.alert(
        gt`Could not remove the evidence`,
        swarmFailureMessage(squashAtomCommandFailure(result), m),
      );
    }
  };
  const deleteClaim = async () => {
    setBusy("delete");
    const result = await remove({ environmentId, input: { swarmId, claim: claim.number } });
    setBusy(null);
    if (result._tag === "Success") {
      if (navigation.isFocused() && navigation.canGoBack()) navigation.goBack();
    } else {
      Dialog.alert(
        gt`Could not delete the claim`,
        swarmFailureMessage(squashAtomCommandFailure(result), m),
      );
    }
  };
  const cite = () => {
    const key = swarmDraftKey(environmentId, swarmId);
    setComposerDraftText(
      key,
      withSwarmToken(getComposerDraftSnapshot(key).text, `claim ${claim.number}`),
    );
    navigation.dispatch(
      StackActions.popTo(
        "Swarm",
        {
          environmentId: String(environmentId),
          swarmId: String(swarmId),
          view: undefined,
          cited: Date.now(),
        },
        { merge: true },
      ),
    );
  };

  const stanceLabel = (stance: SwarmBoardStance) =>
    stance === "supports"
      ? gt({ context: "evidence stance: it speaks for the claim" })`Supports`
      : gt({ context: "evidence stance: it speaks against the claim" })`Opposes`;
  const sourceLabel = (source: SwarmEvidenceSource) =>
    source === "post"
      ? gt({ context: "evidence source: a post in the swarm forum" })`Post`
      : source === "file"
        ? gt({ context: "evidence source: a file in a workspace" })`File`
        : source === "url"
          ? gt({ context: "evidence source: a web link" })`Link`
          : gt({ context: "evidence source: pasted command output" })`Output`;
  const sourcePlaceholder =
    evidence.source === "post"
      ? gt`Post number`
      : evidence.source === "file"
        ? gt`Path, with :line if it helps`
        : evidence.source === "url"
          ? "https://"
          : gt`The command and its output`;
  const evidenceSection = (stance: SwarmBoardStance) => {
    const items = detail.evidence.filter((item) => item.stance === stance);
    return (
      <ListSection title={stance === "supports" ? gt`Supporting evidence` : gt`Opposing evidence`}>
        {items.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            {stance === "supports" ? (
              <T>No supporting evidence yet.</T>
            ) : (
              <T>No opposing evidence yet.</T>
            )}
          </Text>
        ) : (
          items.map((item, index) => (
            <EvidenceItem
              key={item.n}
              separated={index > 0}
              environmentId={environmentId}
              swarmId={swarmId}
              evidence={item}
              scene={scene}
              removing={busy !== null}
              onRemove={
                canDelete
                  ? () =>
                      Dialog.confirm({
                        title: gt`Remove this evidence?`,
                        confirmText: gt({
                          context: "verb, takes one evidence item off a claim",
                        })`Remove`,
                        destructive: true,
                        onConfirm: () => void removeEvidence(item.n),
                      })
                  : null
              }
            />
          ))
        )}
      </ListSection>
    );
  };

  return (
    <ScreenScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      className="flex-1"
      contentContainerClassName="gap-6 px-5 pt-4"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
    >
      <View className="gap-2">
        <Text selectable className="font-t3-medium text-lg text-foreground">
          {claim.statement}
        </Text>
        <View className="gap-0.5">
          <Text className="font-t3-bold text-sm text-foreground">
            {swarmBoardColumnLabel(claim.column, m)}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {swarmBoardColumnHint(claim.column, m)}
          </Text>
        </View>
        <SwarmClaimChecks claim={claim} sessionId={scene.sessionId} />
        {claim.contested ? (
          <View className="gap-0.5">
            <Text className="font-t3-medium text-xs text-danger-foreground">
              {gt({
                context: "badge: newer evidence speaks against where a claim stands",
              })`Contested`}
            </Text>
            <Text className="text-xs text-foreground-muted">
              <T>Evidence against this arrived after it was last checked.</T>
            </Text>
          </View>
        ) : null}
        {claim.placedByPerson ? (
          <Text className="text-xs text-foreground-muted">
            {gt`Placed by a person. Agents can add evidence but not move it. Move it to Dubious to hand it back.`}
          </Text>
        ) : null}
        {canCite ? (
          <View className="flex-row">
            <Button label={gt`Cite in forum`} tone="secondary" size="compact" onPress={cite} />
          </View>
        ) : null}
        {canWrite ? null : (
          <Text className="text-xs text-foreground-muted">
            <T>You can read this board but not change it.</T>
          </Text>
        )}
      </View>

      {evidenceSection("supports")}
      {evidenceSection("opposes")}

      {canWrite ? (
        <>
          <View className="gap-3">
            <ListSection title={gt`Add evidence`}>
              <View className="gap-2 px-3 py-3">
                <SegmentedControl
                  options={(["supports", "opposes"] as const).map((stance) => ({
                    value: stance,
                    label: stanceLabel(stance),
                  }))}
                  selected={evidence.stance}
                  onSelect={(stance) => setEvidence((current) => ({ ...current, stance }))}
                />
                <SegmentedControl
                  options={EVIDENCE_SOURCES.map((source) => ({
                    value: source,
                    label: sourceLabel(source),
                  }))}
                  selected={evidence.source}
                  onSelect={(source) =>
                    setEvidence((current) => ({ ...current, source, value: "" }))
                  }
                />
              </View>
              <View className="border-t border-border-subtle">
                <TextInput
                  accessibilityLabel={sourceLabel(evidence.source)}
                  multiline={evidence.source === "output"}
                  textAlignVertical="top"
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType={
                    evidence.source === "post"
                      ? "number-pad"
                      : evidence.source === "url"
                        ? "url"
                        : "default"
                  }
                  maxLength={2000}
                  placeholder={sourcePlaceholder}
                  placeholderTextColorClassName="accent-foreground-muted"
                  value={evidence.value}
                  onChangeText={(value) => setEvidence((current) => ({ ...current, value }))}
                  editable={busy === null}
                  className={
                    evidence.source === "output"
                      ? `${INPUT_CLASS_NAME} max-h-48 min-h-24 font-mono text-sm`
                      : INPUT_CLASS_NAME
                  }
                />
              </View>
              <View className="border-t border-border-subtle">
                <TextInput
                  accessibilityLabel={gt`What this shows`}
                  multiline
                  textAlignVertical="top"
                  maxLength={500}
                  placeholder={gt`What this shows`}
                  placeholderTextColorClassName="accent-foreground-muted"
                  value={evidence.note}
                  onChangeText={(note) => setEvidence((current) => ({ ...current, note }))}
                  editable={busy === null}
                  className={`${INPUT_CLASS_NAME} max-h-36`}
                />
              </View>
            </ListSection>
            <Button
              label={gt({ context: "verb, attaches evidence to a claim" })`Add`}
              accessibilityLabel={gt`Add evidence`}
              tone="contrast"
              fullWidth
              disabled={busy !== null || evidenceInput === null}
              loading={busy === "evidence"}
              onPress={() => void addEvidence()}
            />
          </View>

          <View className="gap-3">
            <ListSection title={gt`Move claim`} footer={moveBlock ?? undefined}>
              <View className="px-3 py-3">
                <SwarmColumnSwitch selected={to} onSelect={setTo} />
              </View>
              <View className="border-t border-border-subtle">
                <TextInput
                  accessibilityLabel={gt`Why, in one line`}
                  maxLength={200}
                  placeholder={gt`Why, in one line`}
                  placeholderTextColorClassName="accent-foreground-muted"
                  value={reason}
                  onChangeText={setReason}
                  editable={busy === null}
                  className={INPUT_CLASS_NAME}
                />
              </View>
            </ListSection>
            <Button
              label={
                to === claim.column
                  ? gt`Record re-check`
                  : gt({ context: "verb, moves a claim to another board column" })`Move`
              }
              tone="contrast"
              fullWidth
              disabled={busy !== null || moveBlock !== null || reason.trim() === ""}
              loading={busy === "move"}
              onPress={() => void move()}
            />
          </View>
        </>
      ) : null}

      <ListSection title={gt`History`}>
        <HistoryRow
          by={claim.createdBy}
          at={detail.createdAt}
          sessionId={scene.sessionId}
          separated={false}
        >
          <Text className="text-xs text-foreground">
            {gt({ context: "history entry: a claim was put on the evidence board" })`Added`}
          </Text>
        </HistoryRow>
        {detail.moves.map((entry) => (
          <HistoryRow
            key={`${entry.at}:${entry.from}:${entry.to}:${entry.by.handle ?? entry.by.session ?? ""}`}
            by={entry.by}
            at={entry.at}
            sessionId={scene.sessionId}
            separated
            reason={entry.reason}
          >
            {entry.from === entry.to ? (
              <>
                <Text className="text-xs text-foreground">
                  {gt({
                    context: "history entry: a claim was checked again and stayed",
                  })`Re-checked`}
                </Text>
                <Text className="font-t3-medium text-xs text-foreground">
                  {swarmBoardColumnLabel(entry.to, m)}
                </Text>
              </>
            ) : (
              <Text className="font-t3-medium text-xs text-foreground">
                {`${swarmBoardColumnLabel(entry.from, m)} → ${swarmBoardColumnLabel(entry.to, m)}`}
              </Text>
            )}
          </HistoryRow>
        ))}
      </ListSection>

      {canDelete ? (
        <Button
          label={gt`Delete claim`}
          tone="danger"
          fullWidth
          disabled={busy !== null}
          loading={busy === "delete"}
          onPress={() =>
            Dialog.confirm({
              title: gt`Delete claim ${{ number: claim.number }}?`,
              message: gt`This removes the claim with its evidence and history. Posts that cite it keep the number.`,
              confirmText: gt`Delete claim`,
              destructive: true,
              onConfirm: () => void deleteClaim(),
            })
          }
        />
      ) : null}
    </ScreenScrollView>
  );
}

/** One claim of a swarm's evidence board: its evidence, where it stands and how it got there. */
export function SwarmClaimRouteScreen({ route }: StaticScreenProps<SwarmClaimParams>) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const swarmId = SwarmId.make(route.params.swarmId);
  const number = Number(route.params.claim);
  const query = useEnvironmentQuery(
    swarmsBoardClaim({ environmentId, input: { swarmId, claim: number } }),
  );
  // A claim deleted while this page is open fails its next read: the held copy is gone too.
  const gone = isSwarmError(query.failure) && query.failure.reason === "claim-not-found";
  const detail = gone ? null : query.data;
  return (
    <KeyboardAvoidingView automaticOffset behavior="height" className="flex-1 bg-screen">
      <AppBar
        title={gt`Claim ${{ number }}`}
        onBack={() => {
          if (navigation.canGoBack()) navigation.goBack();
        }}
      />
      {detail === null ? (
        query.failure === null ? (
          <EmptyState variant="plain" title={gt`Loading claim…`} detail={gt`One moment.`} />
        ) : (
          <EmptyState
            variant="plain"
            title={gt`This claim could not be loaded.`}
            detail={swarmFailureMessage(query.failure, m)}
            {...(gone ? {} : { actionLabel: gt`Retry`, onAction: query.refresh })}
          />
        )
      ) : (
        <SwarmMediaHost>
          <ClaimDetail
            // A claim's forms start from the claim: another claim's page starts over.
            key={number}
            environmentId={environmentId}
            swarmId={swarmId}
            detail={detail}
            evidencePost={
              route.params.evidencePost === undefined
                ? undefined
                : Number(route.params.evidencePost)
            }
          />
        </SwarmMediaHost>
      )}
    </KeyboardAvoidingView>
  );
}
