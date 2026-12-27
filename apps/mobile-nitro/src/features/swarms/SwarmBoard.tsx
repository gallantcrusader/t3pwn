import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  SWARM_BOARD_COLUMNS,
  swarmBoardActorName,
  swarmBoardCardLabel,
  swarmBoardColumnHint,
  swarmBoardColumnLabel,
  swarmBoardSelfChecked,
} from "@t3tools/client-runtime/state/swarmBoard";
import { swarmFailureMessage } from "@t3tools/client-runtime/state/swarms";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SwarmBoardClaim, SwarmBoardColumn, SwarmId } from "@t3tools/contracts/swarm";
import { msg } from "gt-i18n";
import { useRef, useState } from "react";
import { Text, TextInput, type TextInputRef, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { swarmsBoardWrite } from "../../state/swarms.ts";
import { Button } from "../../ui/Button.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, dismissKeyboard } from "../../ui/uikit.ts";

/** A text field that takes at most `max` characters, the length the board's schema allows. */
export const limitTo = (max: number) => (edit: { readonly proposedText: string }) =>
  edit.proposedText.slice(0, max);

const STATEMENT_LIMIT = limitTo(300);
const NO_ITEMS = [] as const;
const ignore = () => undefined;

/** `Fact | Dubious | False`: the board's column, with each one's claims, or a move's target. */
export function SwarmColumnSwitch(props: {
  readonly selected: SwarmBoardColumn;
  readonly onSelect: (column: SwarmBoardColumn) => void;
  /** Claims per column, shown beside each label. Omit where the switch picks a target. */
  readonly counts?: Readonly<Record<SwarmBoardColumn, number>>;
}) {
  const m = useMessages();
  const { counts } = props;
  return (
    <SegmentedControl
      compact
      options={SWARM_BOARD_COLUMNS.map((column) => {
        const label = swarmBoardColumnLabel(column, m);
        return {
          value: column,
          label: counts === undefined ? label : `${label} ${counts[column]}`,
        };
      })}
      selected={props.selected}
      onSelect={props.onSelect}
    />
  );
}

/** A person or an agent, named as its own element so no sentence is built around it. */
export function SwarmActorChip(props: { readonly name: string }) {
  const theme = useTheme();
  return (
    <View
      layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2 }}
      style={{ background: theme.subtle, cornerRadius: 10 }}
    >
      <Text fontSize={12} fontWeight="medium" color={theme.foreground} iosRenderer="label">
        {props.name}
      </Text>
    </View>
  );
}

/** Who checked a claim, as its card and its own screen both say it. */
export function SwarmClaimChecks(props: {
  readonly claim: SwarmBoardClaim;
  readonly sessionId: string | null;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { claim } = props;
  if (claim.column === "dubious") {
    return (
      <Text fontSize={12} color={theme.secondary}>
        {m(msg("Not checked yet"))}
      </Text>
    );
  }
  return (
    <>
      {claim.checkedBy.length === 0 ? null : (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <Text fontSize={12} color={theme.secondary}>
            {m(msg("Checked by"))}
          </Text>
          {claim.checkedBy.map((actor) => (
            <SwarmActorChip
              key={`${actor.handle ?? ""}:${actor.session ?? ""}:${actor.label ?? ""}`}
              name={swarmBoardActorName(actor, props.sessionId, m)}
            />
          ))}
        </View>
      )}
      {swarmBoardSelfChecked(claim) ? (
        <Text fontSize={12} color={theme.warningForeground} numberOfLines={0}>
          {m(msg("Only its author has checked this"))}
        </Text>
      ) : null}
    </>
  );
}

/** A board list row: one claim, without its evidence, which its own screen fetches. */
export interface SwarmClaimRow {
  readonly claim: SwarmBoardClaim;
  readonly sessionId: string | null;
  readonly onOpen: (claim: number) => void;
}

// The board keeps a claim's object until the claim changes, so identity is the whole comparison.
export const sameSwarmClaimRow = (left: SwarmClaimRow, right: SwarmClaimRow) =>
  left.claim === right.claim && left.sessionId === right.sessionId;

export function SwarmClaimCard(
  props: SwarmClaimRow & {
    /** Names the column on the card, for a list that mixes columns. */
    readonly showColumn?: boolean;
  },
) {
  const theme = useTheme();
  const m = useMessages();
  const { claim } = props;
  return (
    <View layout={{ paddingBottom: 8 }}>
      <View
        layout={{ gap: 6, paddingLeft: 16, paddingRight: 16, paddingTop: 12, paddingBottom: 12 }}
        style={{ background: theme.groupedCard, cornerRadius: 16 }}
      >
        <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
            {m(msg`claim ${{ number: claim.number }}`)}
          </Text>
          {props.showColumn === true ? (
            <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
              {swarmBoardColumnLabel(claim.column, m)}
            </Text>
          ) : null}
          {claim.contested ? (
            <Text fontSize={12} fontWeight="semibold" color={theme.danger}>
              {m(
                msg({
                  context: "badge: newer evidence speaks against where a claim stands",
                })`Contested`,
              )}
            </Text>
          ) : null}
        </View>
        <Text fontSize={16} color={theme.foreground} numberOfLines={0}>
          {claim.statement}
        </Text>
        <Text fontSize={12} color={theme.secondary}>
          {m(
            msg`${{ supporting: claim.supporting }} supporting · ${{ opposing: claim.opposing }} opposing`,
          )}
        </Text>
        <SwarmClaimChecks claim={claim} sessionId={props.sessionId} />
        {claim.placedByPerson ? (
          <Text fontSize={12} color={theme.secondary}>
            {m(msg("Placed by a person"))}
          </Text>
        ) : null}
        {/* Nitro views carry no accessibility label: the overlay gives the card its one label. */}
        <MenuOverlay
          items={NO_ITEMS}
          onSelect={ignore}
          onPress={() => props.onOpen(claim.number)}
          accessibilityTitle={swarmBoardCardLabel(claim, m)}
        />
      </View>
    </View>
  );
}

// What each add-claim input holds until its claim is added. The input sits in a list cell, which
// is recycled with its state once it scrolls away, so the text is kept outside it.
const claimDrafts = new Map<string, string>();

/** One input that puts a new claim on the board. It starts in Dubious; `onAdded` gets its number. */
export function AddSwarmClaim(props: {
  readonly environmentId: EnvironmentId;
  readonly swarmId: SwarmId;
  readonly label: string;
  /** Names this input among the add-claim inputs, so its text survives its cell. */
  readonly draftKey: string;
  readonly onAdded: (claim: number) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const input = useRef<TextInputRef>(null);
  const { draftKey } = props;
  const [statement, setStatement] = useState(() => claimDrafts.get(draftKey) ?? "");
  const change = (text: string) => {
    if (text === "") claimDrafts.delete(draftKey);
    else claimDrafts.set(draftKey, text);
    setStatement(text);
  };
  const [adding, setAdding] = useState(false);
  const add = async () => {
    dismissKeyboard();
    setAdding(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      swarmsBoardWrite,
      {
        environmentId: props.environmentId,
        input: { swarmId: props.swarmId, statement: statement.trim() },
      },
      { reportFailure: false },
    );
    setAdding(false);
    if (result._tag === "Success") {
      change("");
      input.current?.setText("");
      props.onAdded(result.value.claim);
      return;
    }
    alert(
      mNow(msg("Could not add the claim")),
      swarmFailureMessage(squashAtomCommandFailure(result), mNow),
    );
  };
  return (
    <View layout={{ gap: 6 }}>
      <Text fontSize={12} color={theme.secondary} layout={{ paddingLeft: 16 }}>
        {props.label}
      </Text>
      <View layout={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
        <View
          layout={{ flex: 1, minWidth: 0, paddingLeft: 16, paddingRight: 16 }}
          style={{ background: theme.groupedCard, cornerRadius: 20 }}
        >
          <TextInput
            ref={input}
            multiline
            defaultValue={statement}
            placeholder={m(msg("One short statement that can be checked"))}
            onBeforeTextChange={STATEMENT_LIMIT}
            onTextChanged={(edit) => change(edit.text)}
            layout={{
              height: undefined,
              minHeight: 40,
              maxHeight: 112,
              paddingTop: 10,
              paddingBottom: 9,
            }}
          />
        </View>
        <Button
          label={m(msg({ context: "verb, puts a new claim on the evidence board" })`Add`)}
          tone="contrast"
          compact
          disabled={adding || statement.trim() === ""}
          onPress={() => void add()}
        />
      </View>
    </View>
  );
}

/** What stands above the board's claims: the add-claim input, the column switch and its hint. */
export function SwarmBoardHead(props: {
  readonly environmentId: EnvironmentId;
  readonly swarmId: SwarmId;
  readonly counts: Readonly<Record<SwarmBoardColumn, number>>;
  readonly column: SwarmBoardColumn;
  readonly onColumn: (column: SwarmBoardColumn) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { environmentId, column } = props;
  const canWrite = useAtomValue(swarmsBoardWrite.permissionAtom(environmentId));
  return (
    <View layout={{ gap: 12, paddingBottom: 12 }}>
      {canWrite ? (
        <AddSwarmClaim
          environmentId={environmentId}
          swarmId={props.swarmId}
          label={m(msg("Add a claim"))}
          draftKey={`${environmentId}:${props.swarmId}`}
          onAdded={() => props.onColumn("dubious")}
        />
      ) : (
        <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
          {m(msg("You can read this board but not change it."))}
        </Text>
      )}
      <SwarmColumnSwitch selected={column} onSelect={props.onColumn} counts={props.counts} />
      <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
        {swarmBoardColumnHint(column, m)}
      </Text>
    </View>
  );
}
