import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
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
import { swarmAuthorWorkspace } from "@t3tools/client-runtime/state/swarmPosts";
import { swarmFailureMessage } from "@t3tools/client-runtime/state/swarms";
import {
  isSwarmError,
  type Swarm,
  type SwarmBoardActor,
  type SwarmBoardClaimDetail,
  type SwarmBoardColumn,
  type SwarmBoardDeleteInput,
  type SwarmBoardEvidence,
  type SwarmBoardStance,
  type SwarmBoardWriteRpcInput,
  type SwarmId,
} from "@t3tools/contracts/swarm";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, type Msg } from "gt-i18n";
import { memo, type ReactNode, useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession } from "../../state/server.ts";
import {
  swarmForum,
  swarmsBoardClaim,
  swarmsBoardDelete,
  swarmsBoardWrite,
  swarmsPost,
} from "../../state/swarms.ts";
import { projectAtomOrNone } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirm, dismissKeyboard } from "../../ui/uikit.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";
import { limitTo, SwarmActorChip, SwarmClaimChecks, SwarmColumnSwitch } from "./SwarmBoard.tsx";
import { addSwarmDraftToken } from "./SwarmComposer.tsx";
import { SwarmMarkdown } from "./SwarmMarkdown.tsx";
import { SwarmPostChip } from "./SwarmPostParts.tsx";

const NOTE_LIMIT = limitTo(500);
const SOURCE_LIMIT = limitTo(2000);
const REASON_LIMIT = limitTo(200);
const NO_MEMBERS: Pick<Swarm, "members"> = { members: [] };
const META_ROW = {
  flexDirection: "row" as const,
  flexWrap: "wrap" as const,
  alignItems: "center" as const,
  gap: 8,
};

const STANCES: ReadonlyArray<{ readonly value: SwarmBoardStance; readonly label: string | Msg }> = [
  {
    value: "supports",
    label: msg({ context: "stance of evidence: it speaks for the claim" })`Supports`,
  },
  {
    value: "opposes",
    label: msg({ context: "stance of evidence: it speaks against the claim" })`Opposes`,
  },
];
const SOURCES: ReadonlyArray<{
  readonly value: SwarmEvidenceSource;
  readonly label: string | Msg;
  /** Absent for a link, whose placeholder is not words. */
  readonly placeholder?: string | Msg;
}> = [
  {
    value: "post",
    label: msg({ context: "evidence source: a post in the swarm's forum" })`Post`,
    placeholder: msg("Post number"),
  },
  {
    value: "file",
    label: msg({ context: "evidence source: a file in a workspace" })`File`,
    placeholder: msg("Path, with :line if it helps"),
  },
  {
    value: "url",
    label: msg({ context: "evidence source: a web address" })`Link`,
  },
  {
    value: "output",
    label: msg({ context: "evidence source: a command and what it printed" })`Output`,
    placeholder: msg("The command and its output"),
  },
];

function SectionTitle(props: { readonly children: string }) {
  const theme = useTheme();
  return (
    <Text fontSize={13} fontWeight="semibold" color={theme.secondary} layout={{ paddingTop: 8 }}>
      {props.children}
    </Text>
  );
}

function Field(props: { readonly children: ReactNode }) {
  const theme = useTheme();
  return (
    <View
      layout={{ paddingLeft: 16, paddingRight: 16, paddingTop: 4, paddingBottom: 4 }}
      style={{ background: theme.groupedCard, cornerRadius: 16 }}
    >
      {props.children}
    </View>
  );
}

/** Takes a claim, or one evidence item of it, off the board once the person confirms. */
async function deleteFromBoard(
  environmentId: EnvironmentId,
  input: SwarmBoardDeleteInput,
  confirmation: Parameters<typeof confirm>[0],
  failureTitle: string,
) {
  if (!(await confirm(confirmation))) return false;
  const result = await runAtomCommand(
    appAtomRegistry,
    swarmsBoardDelete,
    { environmentId, input },
    { reportFailure: false },
  );
  if (result._tag === "Success") return true;
  alert(failureTitle, swarmFailureMessage(squashAtomCommandFailure(result), mNow));
  return false;
}

interface EvidenceContext {
  readonly environmentId: EnvironmentId;
  readonly swarmId: SwarmId;
  readonly claim: number;
  readonly members: Pick<Swarm, "members">;
  readonly projectRoot: string;
  readonly sessionId: string | null;
  readonly nowMs: number;
  /** This client may remove evidence. */
  readonly canRemove: boolean;
}

function EvidenceItem(props: EvidenceContext & { readonly evidence: SwarmBoardEvidence }) {
  const theme = useTheme();
  const m = useMessages();
  const { environmentId, swarmId, evidence, members, projectRoot } = props;
  const workspace = swarmAuthorWorkspace(evidence.by.handle, members, projectRoot);
  const roots = [workspace.root, projectRoot, ...members.members.map((member) => member.root)];
  const remove = () =>
    void deleteFromBoard(
      environmentId,
      { swarmId, claim: props.claim, evidence: evidence.n },
      {
        title: mNow(msg("Remove this evidence?")),
        message: evidence.note,
        confirmText: mNow(msg({ context: "verb, takes an evidence item off a claim" })`Remove`),
        destructive: true,
      },
      mNow(msg("Could not remove the evidence")),
    );
  return (
    <View layout={{ gap: 8, paddingTop: 10 }}>
      <SwarmMarkdown
        environmentId={environmentId}
        text={swarmEvidenceMarkdown(evidence, roots)}
        workspace={workspace}
      />
      {evidence.post === null ? null : (
        <SwarmPostChip
          environmentId={environmentId}
          swarmId={swarmId}
          number={evidence.post}
          sessionId={props.sessionId}
        />
      )}
      <View layout={META_ROW}>
        <SwarmActorChip name={swarmBoardActorName(evidence.by, props.sessionId, m)} />
        <Text fontSize={12} color={theme.secondary}>
          {formatCompactRelativeTime(evidence.createdAt, m, props.nowMs)}
        </Text>
        {evidence.unanswered ? (
          <Text fontSize={12} fontWeight="semibold" color={theme.danger}>
            {m(msg("New since last check"))}
          </Text>
        ) : null}
        {props.canRemove ? (
          <Pressable onPress={remove} layout={{ paddingTop: 4, paddingBottom: 4 }}>
            <Text fontSize={12} fontWeight="medium" color={theme.danger}>
              {m(msg("Remove evidence"))}
            </Text>
          </Pressable>
        ) : null}
      </View>
      <View layout={{ height: 1, marginTop: 2 }} style={{ background: theme.separator }} />
    </View>
  );
}

// Memoized, like History: typing in a form below must not draw the evidence again.
const EvidenceList = memo(function EvidenceList(
  props: EvidenceContext & {
    readonly evidence: ReadonlyArray<SwarmBoardEvidence>;
    readonly stance: SwarmBoardStance;
  },
) {
  const theme = useTheme();
  const m = useMessages();
  const { evidence, stance, ...context } = props;
  const items = evidence.filter((item) => item.stance === stance);
  if (items.length === 0) {
    return (
      <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
        {stance === "supports"
          ? m(msg("No supporting evidence yet."))
          : m(msg("No opposing evidence yet."))}
      </Text>
    );
  }
  return (
    <View>
      {items.map((item) => (
        <EvidenceItem key={item.n} {...context} evidence={item} />
      ))}
    </View>
  );
});

function HistoryRow(props: {
  readonly by: SwarmBoardActor;
  readonly at: string;
  readonly sessionId: string | null;
  readonly nowMs: number;
  /** What happened, as its own elements: a column label is never set inside a sentence. */
  readonly children: ReactNode;
  readonly reason?: string;
}) {
  const theme = useTheme();
  const m = useMessages();
  return (
    <View layout={{ gap: 4, paddingTop: 8 }}>
      <View layout={META_ROW}>
        <SwarmActorChip name={swarmBoardActorName(props.by, props.sessionId, m)} />
        {props.children}
        <Text fontSize={12} color={theme.secondary}>
          {formatCompactRelativeTime(props.at, m, props.nowMs)}
        </Text>
      </View>
      {props.reason === undefined ? null : (
        <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
          {props.reason}
        </Text>
      )}
    </View>
  );
}

const History = memo(function History(props: {
  readonly detail: SwarmBoardClaimDetail;
  readonly sessionId: string | null;
  readonly nowMs: number;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { detail } = props;
  const label = (text: string) => (
    <Text fontSize={13} fontWeight="medium" color={theme.foreground}>
      {text}
    </Text>
  );
  return (
    <View>
      <HistoryRow
        by={detail.claim.createdBy}
        at={detail.createdAt}
        sessionId={props.sessionId}
        nowMs={props.nowMs}
      >
        {label(m(msg({ context: "history entry: the claim was put on the board" })`Added`))}
      </HistoryRow>
      {detail.moves.map((move) => (
        <HistoryRow
          key={`${move.at}:${move.from}:${move.to}:${move.by.handle ?? move.by.session ?? ""}`}
          by={move.by}
          at={move.at}
          sessionId={props.sessionId}
          nowMs={props.nowMs}
          reason={move.reason}
        >
          {move.from === move.to ? (
            <>
              {label(
                m(
                  msg({
                    context: "history entry: the claim was checked again and stays in its column",
                  })`Re-checked`,
                ),
              )}
              {label(swarmBoardColumnLabel(move.to, m))}
            </>
          ) : (
            <>
              {label(swarmBoardColumnLabel(move.from, m))}
              {label("→")}
              {label(swarmBoardColumnLabel(move.to, m))}
            </>
          )}
        </HistoryRow>
      ))}
    </View>
  );
});

const emptyEvidence = (evidencePost: number | undefined): SwarmEvidenceDraft => ({
  stance: "supports",
  source: "post",
  value: evidencePost === undefined ? "" : String(evidencePost),
  note: "",
});

function Claim(props: {
  readonly environmentId: EnvironmentId;
  readonly swarmId: SwarmId;
  readonly detail: SwarmBoardClaimDetail;
  readonly evidencePost: number | undefined;
}) {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environmentId, swarmId, detail } = props;
  const { claim } = detail;
  const swarm = useAtomValue(swarmForum({ environmentId, input: { swarmId } }), (result) => {
    const forum = AsyncResult.getOrElse(result, () => null);
    return forum === null || forum === "deleted" ? null : forum.swarm;
  });
  const projectRoot =
    useAtomValue(projectAtomOrNone(environmentId, swarm?.projectId))?.workspaceRoot ?? "";
  const sessionId = useAtomValue(
    environmentSession.sessionStateAtom(environmentId),
    (result) => AsyncResult.getOrElse(result, () => null)?.sessionId ?? null,
  );
  const canWrite = useAtomValue(swarmsBoardWrite.permissionAtom(environmentId));
  const canDelete = useAtomValue(swarmsBoardDelete.permissionAtom(environmentId));
  const canPost = useAtomValue(swarmsPost.permissionAtom(environmentId));
  const nowMs = useNowMinuteMs();
  // The page's list recycles a block's cell, with its state, once the block scrolls away. The
  // forms' text is held here, so a field that comes back shows it again.
  const [evidence, setEvidence] = useState(() => emptyEvidence(props.evidencePost));
  const [evidenceRound, setEvidenceRound] = useState(0);
  const [moveTo, setMoveTo] = useState<SwarmBoardColumn | null>(null);
  const [reason, setReason] = useState("");
  const [moveRound, setMoveRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const to = moveTo ?? claim.column;
  const moveBlock = swarmBoardMoveBlock(claim, to, m);
  const evidenceInput = swarmEvidenceDraftInput(evidence).input;
  const source = SOURCES.find((candidate) => candidate.value === evidence.source) ?? SOURCES[0]!;
  const members = swarm ?? NO_MEMBERS;

  const write = async (
    title: string,
    input: Pick<SwarmBoardWriteRpcInput, "evidence" | "move">,
  ) => {
    dismissKeyboard();
    setBusy(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      swarmsBoardWrite,
      { environmentId, input: { swarmId, claim: claim.number, ...input } },
      { reportFailure: false },
    );
    setBusy(false);
    if (result._tag === "Success") return true;
    alert(title, swarmFailureMessage(squashAtomCommandFailure(result), mNow));
    return false;
  };
  const addEvidence = async () => {
    if (evidenceInput === null) return;
    if (await write(mNow(msg("Could not add the evidence")), { evidence: [evidenceInput] })) {
      setEvidence((held) => ({ ...held, value: "", note: "" }));
      setEvidenceRound((round) => round + 1);
    }
  };
  const move = async () => {
    const moved = await write(mNow(msg("Could not move the claim")), {
      // The column this client shows: the server refuses the move when it has changed since.
      move: { to, reason: reason.trim(), from: claim.column },
    });
    if (!moved) return;
    setMoveTo(null);
    setReason("");
    setMoveRound((round) => round + 1);
  };
  const deleteClaim = async () => {
    setBusy(true);
    const deleted = await deleteFromBoard(
      environmentId,
      { swarmId, claim: claim.number },
      {
        title: mNow(msg`Delete claim ${{ number: claim.number }}?`),
        message: mNow(
          msg(
            "This removes the claim with its evidence and history. Posts that cite it keep the number.",
          ),
        ),
        confirmText: mNow(msg("Delete claim")),
        destructive: true,
      },
      mNow(msg("Could not delete the claim")),
    );
    setBusy(false);
    if (deleted && navigation.canGoBack()) navigation.goBack();
  };
  const cite = () => {
    addSwarmDraftToken(environmentId, swarmId, `claim ${claim.number}`);
    // Without `view`, the swarm's screen comes back showing the forum, where the post box is.
    navigation.popTo("Swarm", { environmentId, swarmId });
  };

  const evidenceContext = {
    environmentId,
    swarmId,
    claim: claim.number,
    members,
    projectRoot,
    sessionId,
    nowMs,
    canRemove: canDelete,
  };

  return (
    <ScrollPage
      lazy
      gap={12}
      paddingTop={16}
      paddingBottom={32}
      paddingHorizontal={20}
      background={theme.screen}
    >
      <Text
        key="statement"
        fontSize={20}
        fontWeight="semibold"
        color={theme.foreground}
        numberOfLines={0}
      >
        {claim.statement}
      </Text>
      <View key="column" layout={{ gap: 6 }}>
        <View layout={META_ROW}>
          <Text fontSize={15} fontWeight="semibold" color={theme.foreground}>
            {swarmBoardColumnLabel(claim.column, m)}
          </Text>
          {claim.contested ? (
            <Text fontSize={13} fontWeight="semibold" color={theme.danger}>
              {m(
                msg({
                  context: "badge: newer evidence speaks against where a claim stands",
                })`Contested`,
              )}
            </Text>
          ) : null}
        </View>
        <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
          {swarmBoardColumnHint(claim.column, m)}
        </Text>
        {claim.contested ? (
          <Text fontSize={13} color={theme.danger} numberOfLines={0}>
            {m(msg("Evidence against this arrived after it was last checked."))}
          </Text>
        ) : null}
        <SwarmClaimChecks claim={claim} sessionId={sessionId} />
        {claim.placedByPerson ? (
          <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
            {m(
              msg(
                "Placed by a person. Agents can add evidence but not move it. Move it to Dubious to hand it back.",
              ),
            )}
          </Text>
        ) : null}
      </View>
      <SectionTitle key="supporting-title">{m(msg("Supporting evidence"))}</SectionTitle>
      <EvidenceList
        key="supporting"
        {...evidenceContext}
        evidence={detail.evidence}
        stance="supports"
      />
      <SectionTitle key="opposing-title">{m(msg("Opposing evidence"))}</SectionTitle>
      <EvidenceList
        key="opposing"
        {...evidenceContext}
        evidence={detail.evidence}
        stance="opposes"
      />
      {canWrite ? (
        <>
          <SectionTitle key="evidence-title">{m(msg("Add evidence"))}</SectionTitle>
          <SegmentedControl
            key="evidence-stance"
            compact
            options={STANCES.map((option) => ({ value: option.value, label: m(option.label) }))}
            selected={evidence.stance}
            onSelect={(stance) => setEvidence((held) => ({ ...held, stance }))}
          />
          <SegmentedControl
            key="evidence-source"
            compact
            options={SOURCES.map((option) => ({ value: option.value, label: m(option.label) }))}
            selected={evidence.source}
            onSelect={(next) => {
              if (next === evidence.source) return;
              setEvidence((held) => ({ ...held, source: next, value: "" }));
              setEvidenceRound((round) => round + 1);
            }}
          />
          <Field key="evidence-value">
            <TextInput
              // A new field for each source and after each add: its kind and its text start over.
              key={`${evidence.source}:${evidenceRound}`}
              multiline={evidence.source === "output"}
              defaultValue={evidence.value}
              placeholder={source.placeholder === undefined ? "https://" : m(source.placeholder)}
              onBeforeTextChange={SOURCE_LIMIT}
              onTextChanged={(change) => setEvidence((held) => ({ ...held, value: change.text }))}
              {...(evidence.source === "output"
                ? { layout: { height: undefined, minHeight: 96, maxHeight: 240 } }
                : {})}
            />
          </Field>
          <Field key="evidence-note">
            <TextInput
              key={evidenceRound}
              multiline
              defaultValue={evidence.note}
              placeholder={m(msg("What this shows"))}
              onBeforeTextChange={NOTE_LIMIT}
              onTextChanged={(change) => setEvidence((held) => ({ ...held, note: change.text }))}
              layout={{ height: undefined, minHeight: 64, maxHeight: 160 }}
            />
          </Field>
          <Button
            key="evidence-add"
            label={m(msg({ context: "verb, attaches evidence to a claim" })`Add`)}
            tone="contrast"
            compact
            disabled={busy || evidenceInput === null}
            onPress={() => void addEvidence()}
          />
          <SectionTitle key="move-title">{m(msg("Move claim"))}</SectionTitle>
          <SwarmColumnSwitch key="move-to" selected={to} onSelect={setMoveTo} />
          <Field key="move-reason">
            <TextInput
              key={moveRound}
              defaultValue={reason}
              placeholder={m(msg("Why, in one line"))}
              onBeforeTextChange={REASON_LIMIT}
              onTextChanged={(change) => setReason(change.text)}
            />
          </Field>
          {moveBlock === null ? null : (
            <Text key="move-block" fontSize={13} color={theme.secondary} numberOfLines={0}>
              {moveBlock}
            </Text>
          )}
          <Button
            key="move"
            label={
              to === claim.column
                ? m(msg("Record re-check"))
                : m(msg({ context: "verb, puts a claim in another board column" })`Move`)
            }
            tone="contrast"
            compact
            disabled={busy || moveBlock !== null || reason.trim() === ""}
            onPress={() => void move()}
          />
        </>
      ) : (
        <Text key="read-only" fontSize={13} color={theme.secondary} numberOfLines={0}>
          {m(msg("You can read this board but not change it."))}
        </Text>
      )}
      <SectionTitle key="history-title">{m(msg("History"))}</SectionTitle>
      <History key="history" detail={detail} sessionId={sessionId} nowMs={nowMs} />
      {canPost && swarm?.status === "running" ? (
        <Button key="cite" label={m(msg("Cite in forum"))} compact onPress={cite} />
      ) : null}
      {canDelete ? (
        <Button
          key="delete"
          label={m(msg("Delete claim"))}
          tone="danger"
          compact
          disabled={busy}
          onPress={() => void deleteClaim()}
        />
      ) : null}
    </ScrollPage>
  );
}

/** One claim of a swarm's board: its evidence, where it stands and why, and what changes it. */
export function SwarmClaimScreen() {
  const theme = useTheme();
  const m = useMessages();
  const params = useRoute().params as DetailRoutes["SwarmClaim"];
  const { environmentId, swarmId } = params;
  const claimAtom = swarmsBoardClaim({ environmentId, input: { swarmId, claim: params.claim } });
  const result = useAtomValue(claimAtom);
  const retry = useAtomRefresh(claimAtom);
  const failure = result._tag === "Failure" ? Cause.squash(result.cause) : null;
  // A deleted claim fails the read but leaves its last detail behind as the previous value.
  const detail =
    isSwarmError(failure) && failure.reason === "claim-not-found"
      ? null
      : AsyncResult.getOrElse(result, () => null);
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      {detail !== null ? (
        <Claim
          environmentId={environmentId}
          swarmId={swarmId}
          detail={detail}
          evidencePost={params.evidencePost}
        />
      ) : result._tag === "Failure" ? (
        <ListMessage
          icon="exclamationmark.triangle"
          title={m(msg("This claim could not be loaded."))}
          detail={swarmFailureMessage(failure, m)}
          actionLabel={m(msg("Retry"))}
          onAction={retry}
        />
      ) : (
        <ListMessage icon="ellipsis" title={m(msg("Loading claim…"))} />
      )}
    </View>
  );
}
