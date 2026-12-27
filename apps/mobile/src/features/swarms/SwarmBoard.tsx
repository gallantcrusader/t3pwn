import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { StackActions, useNavigation } from "@react-navigation/native";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  SWARM_BOARD_COLUMNS,
  swarmBoardActorName,
  swarmBoardCardLabel,
  swarmBoardColumnHint,
  swarmBoardColumnLabel,
  swarmBoardColumns,
  swarmBoardEmptyText,
  swarmBoardSelfChecked,
  type SwarmBoard,
} from "@t3tools/client-runtime/state/swarmBoard";
import { swarmFailureMessage } from "@t3tools/client-runtime/state/swarms";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SwarmBoardClaim, SwarmBoardColumn, SwarmId } from "@t3tools/contracts/swarm";
import { T, useGT, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { swarmsBoardWrite } from "../../state/swarms";
import { useAtomCommand } from "../../state/use-atom-command";

/** The longest statement the board takes. */
export const SWARM_CLAIM_STATEMENT_MAX_LENGTH = 300;

/** `Fact | Dubious | False`: the board's column tabs, or the target of a move. */
export function SwarmColumnSwitch(props: {
  readonly selected: SwarmBoardColumn;
  readonly onSelect: (column: SwarmBoardColumn) => void;
  /** Claims per column, shown beside each label: the switch is then the board's tab list. */
  readonly counts?: Readonly<Record<SwarmBoardColumn, number>> | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { counts } = props;
  if (counts === undefined) {
    return (
      <SegmentedControl
        options={SWARM_BOARD_COLUMNS.map((column) => ({
          value: column,
          label: swarmBoardColumnLabel(column, m),
        }))}
        selected={props.selected}
        onSelect={props.onSelect}
      />
    );
  }
  const countLabel = (column: SwarmBoardColumn) =>
    column === "fact"
      ? gt`Fact, ${{ count: counts.fact }} claims`
      : column === "dubious"
        ? gt`Dubious, ${{ count: counts.dubious }} claims`
        : gt`False, ${{ count: counts.false }} claims`;
  return (
    <View accessibilityRole="tablist" accessibilityLabel={gt`Board column`}>
      <SegmentedControl
        role="tab"
        options={SWARM_BOARD_COLUMNS.map((column) => ({
          value: column,
          label: `${swarmBoardColumnLabel(column, m)} ${counts[column]}`,
          accessibilityLabel: countLabel(column),
        }))}
        selected={props.selected}
        onSelect={props.onSelect}
      />
    </View>
  );
}

/** Who checked a claim, as the card and the claim's own page both say it. */
export function SwarmClaimChecks(props: {
  readonly claim: SwarmBoardClaim;
  readonly sessionId: string | null;
}) {
  const m = useMessages();
  const { claim } = props;
  if (claim.column === "dubious") {
    return (
      <Text className="text-xs text-foreground-muted">
        <T>Not checked yet</T>
      </Text>
    );
  }
  return (
    <>
      {claim.checkedBy.length === 0 ? null : (
        <View className="flex-row flex-wrap items-center gap-1.5">
          <Text className="text-xs text-foreground-muted">
            <T>Checked by</T>
          </Text>
          {claim.checkedBy.map((actor) => (
            <View
              key={`${actor.handle ?? ""}:${actor.session ?? ""}:${actor.label ?? ""}`}
              className="rounded-full bg-subtle px-2 py-0.5"
            >
              <Text className="font-t3-medium text-xs text-foreground">
                {swarmBoardActorName(actor, props.sessionId, m)}
              </Text>
            </View>
          ))}
        </View>
      )}
      {swarmBoardSelfChecked(claim) ? (
        <Text className="text-xs text-warning-foreground">
          <T>Only its author has checked this</T>
        </Text>
      ) : null}
    </>
  );
}

/** One claim as the board lists it. It holds no evidence: the claim's page fetches that. */
export function SwarmClaimCard(props: {
  readonly claim: SwarmBoardClaim;
  readonly sessionId: string | null;
  /** Names the column on the card, for a list that mixes columns. */
  readonly showColumn?: boolean | undefined;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { claim } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={swarmBoardCardLabel(claim, m)}
      className="gap-1.5 rounded-2xl bg-grouped-card px-4 py-3 active:opacity-70"
      onPress={props.onPress}
    >
      <View className="flex-row flex-wrap items-center gap-2">
        <Text className="font-t3-medium text-xs text-foreground-muted">
          {gt`claim ${{ number: claim.number }}`}
        </Text>
        {props.showColumn ? (
          <Text className="font-t3-medium text-xs text-foreground">
            {swarmBoardColumnLabel(claim.column, m)}
          </Text>
        ) : null}
        {claim.contested ? (
          <Text className="font-t3-medium text-xs text-danger-foreground">
            {gt({
              context: "badge: newer evidence speaks against where a claim stands",
            })`Contested`}
          </Text>
        ) : null}
      </View>
      <Text className="text-base text-foreground">{claim.statement}</Text>
      <Text className="text-xs text-foreground-muted">
        {gt`${{ supporting: claim.supporting }} supporting · ${{ opposing: claim.opposing }} opposing`}
      </Text>
      <SwarmClaimChecks claim={claim} sessionId={props.sessionId} />
      {claim.placedByPerson ? (
        <Text className="text-xs text-foreground-muted">
          <T>Placed by a person</T>
        </Text>
      ) : null}
    </Pressable>
  );
}

/** The Board view of a swarm: one column at a time, opening on Dubious. */
export function SwarmBoardList(props: {
  readonly environmentId: EnvironmentId;
  readonly swarmId: SwarmId;
  /** The swarm's header with the Forum | Board switch, shared with the forum's list. */
  readonly header: ReactNode;
  /** Null while the board loads, or when it could not be loaded. */
  readonly board: SwarmBoard | null;
  readonly error: string | null;
  readonly onRetry: () => void;
  readonly sessionId: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { environmentId, swarmId, board } = props;
  const write = useAtomCommand(swarmsBoardWrite);
  const canWrite = useAtomValue(swarmsBoardWrite.permissionAtom(environmentId));
  const [column, setColumn] = useState<SwarmBoardColumn>("dubious");
  const [statement, setStatement] = useState("");
  const [adding, setAdding] = useState(false);
  const columns = swarmBoardColumns(board?.claims ?? []);
  const add = async () => {
    setAdding(true);
    const result = await write({ environmentId, input: { swarmId, statement: statement.trim() } });
    setAdding(false);
    if (result._tag === "Success") {
      setStatement("");
      setColumn("dubious");
    } else {
      Dialog.alert(
        gt`Could not add the claim`,
        swarmFailureMessage(squashAtomCommandFailure(result), m),
      );
    }
  };
  const header = (
    <View className="gap-3 pb-3">
      {props.header}
      {board === null ? null : (
        <>
          {canWrite ? (
            <View className="flex-row items-end gap-2">
              <TextInput
                accessibilityLabel={gt`Add a claim`}
                multiline
                maxLength={SWARM_CLAIM_STATEMENT_MAX_LENGTH}
                placeholder={gt`One short statement that can be checked`}
                placeholderTextColorClassName="accent-foreground-muted"
                value={statement}
                onChangeText={setStatement}
                editable={!adding}
                className="max-h-28 min-h-11 min-w-0 flex-1 rounded-2xl border border-border px-4 py-2.5 text-base text-foreground"
              />
              <View>
                <Button
                  label={gt({ context: "verb, puts a new claim on the evidence board" })`Add`}
                  accessibilityLabel={gt`Add a claim`}
                  tone="contrast"
                  disabled={adding || statement.trim() === ""}
                  loading={adding}
                  onPress={() => void add()}
                />
              </View>
            </View>
          ) : (
            <Text className="text-xs text-foreground-muted">
              <T>You can read this board but not change it.</T>
            </Text>
          )}
          <SwarmColumnSwitch
            selected={column}
            onSelect={setColumn}
            counts={{
              fact: columns.fact.length,
              dubious: columns.dubious.length,
              false: columns.false.length,
            }}
          />
          <Text className="text-xs text-foreground-muted">{swarmBoardColumnHint(column, m)}</Text>
        </>
      )}
    </View>
  );
  return (
    <LegendList<SwarmBoardClaim>
      renderScrollComponent={NativeScrollView}
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 24 }}
      data={columns[column]}
      extraData={props.sessionId}
      estimatedItemSize={120}
      keyExtractor={(claim) => String(claim.number)}
      ListHeaderComponent={header}
      ListEmptyComponent={
        board !== null ? (
          <Text className="py-4 text-sm text-foreground-muted">
            {board.claims.length === 0 ? (
              <T>No claims yet. Agents put what they conclude here, with the evidence for it.</T>
            ) : (
              swarmBoardEmptyText(column, m)
            )}
          </Text>
        ) : props.error === null ? (
          <Text className="py-4 text-sm text-foreground-muted">
            <T>Loading the board…</T>
          </Text>
        ) : (
          <View className="items-start gap-2 py-4">
            <Text className="text-sm text-foreground-muted">
              <T>The board could not be loaded.</T>
            </Text>
            <Button label={gt`Retry`} tone="text" size="compact" onPress={props.onRetry} />
          </View>
        )
      }
      renderItem={({ item }) => (
        <View className="pb-2">
          <SwarmClaimCard
            claim={item}
            sessionId={props.sessionId}
            onPress={() =>
              navigation.dispatch(
                StackActions.push("SwarmClaim", {
                  environmentId: String(environmentId),
                  swarmId: String(swarmId),
                  claim: item.number,
                }),
              )
            }
          />
        </View>
      )}
    />
  );
}
