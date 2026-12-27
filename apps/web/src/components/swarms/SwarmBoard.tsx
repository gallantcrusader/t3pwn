import { useAtomValue } from "@effect/atom-react";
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
} from "@t3tools/client-runtime/state/swarmBoard";
import { swarmFailureMessage } from "@t3tools/client-runtime/state/swarms";
import type { SwarmBoardActor, SwarmBoardClaim, SwarmBoardColumn } from "@t3tools/contracts/swarm";
import { T, useGT, useMessages } from "gt-react";
import { memo, use, useId, useState } from "react";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { swarmBoard, swarmsBoardWrite } from "../../state/swarms";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { SwarmAvatar, SwarmPersonAvatar } from "./SwarmAvatar";
import { SwarmForumContext } from "./swarmForumContext";
import { SwarmTabs } from "./SwarmTabs";

const actorKey = (actor: SwarmBoardActor) =>
  `${actor.handle ?? ""}:${actor.session ?? ""}:${actor.label ?? ""}`;

/** Who acted on the board: an agent with its avatar, or a person as this client sees them. */
export function SwarmActorName({ actor }: { readonly actor: SwarmBoardActor }) {
  const m = useMessages();
  const forum = use(SwarmForumContext);
  const member =
    actor.handle === null
      ? undefined
      : forum.members.find((entry) => entry.handle === actor.handle);
  return (
    <span className="inline-flex items-center gap-1.5">
      {actor.handle === null ? (
        <SwarmPersonAvatar />
      ) : (
        <SwarmAvatar handle={actor.handle} ordinal={member?.ordinal ?? 0} />
      )}
      <span className={cn("font-medium text-foreground", actor.handle !== null && "font-mono")}>
        {swarmBoardActorName(actor, forum.sessionId, m)}
      </span>
    </span>
  );
}

/**
 * Where a claim stands in its column: who checked it, whether only its author did, and whether a
 * person holds it there. A card shows the short lines; the claim's detail explains them.
 */
export function SwarmClaimStanding({
  claim,
  sessionId,
  detailed = false,
}: {
  readonly claim: SwarmBoardClaim;
  readonly sessionId: string | null;
  readonly detailed?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <>
      {claim.column === "dubious" ? (
        <span className="text-xs text-muted-foreground">
          <T>Not checked yet</T>
        </span>
      ) : claim.checkedBy.length === 0 ? null : (
        <span className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          <T>Checked by</T>
          {claim.checkedBy.map((actor) => (
            <span
              key={actorKey(actor)}
              className={cn(
                "rounded-full border border-input px-1.5 text-foreground",
                actor.handle !== null && "font-mono",
              )}
            >
              {swarmBoardActorName(actor, sessionId, m)}
            </span>
          ))}
        </span>
      )}
      {detailed && claim.contested ? (
        <span className="text-xs text-muted-foreground">
          <T>Evidence against this arrived after it was last checked.</T>
        </span>
      ) : null}
      {swarmBoardSelfChecked(claim) ? (
        <span className="text-xs text-muted-foreground">
          <T>Only its author has checked this</T>
        </span>
      ) : null}
      {claim.placedByPerson ? (
        <span className="text-xs text-muted-foreground">
          {detailed ? (
            gt`Placed by a person. Agents can add evidence but not move it. Move it to Dubious to hand it back.`
          ) : (
            <T>Placed by a person</T>
          )}
        </span>
      ) : null}
    </>
  );
}

const ClaimCard = memo(function ClaimCard({
  claim,
  sessionId,
  onOpen,
}: {
  readonly claim: SwarmBoardClaim;
  readonly sessionId: string | null;
  readonly onOpen: (number: number) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <li>
      <button
        type="button"
        aria-label={swarmBoardCardLabel(claim, m)}
        className="flex w-full flex-col gap-1.5 rounded-lg border bg-card p-2.5 text-left outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={() => onOpen(claim.number)}
      >
        <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span className="font-mono">{gt`claim ${{ number: claim.number }}`}</span>
          {claim.contested ? (
            <Badge variant="warning" size="sm">
              <T>Contested</T>
            </Badge>
          ) : null}
        </span>
        <span className="line-clamp-4 text-sm break-words">{claim.statement}</span>
        <span className="text-xs text-muted-foreground">
          {gt`${{ supporting: claim.supporting }} supporting · ${{ opposing: claim.opposing }} opposing`}
        </span>
        <SwarmClaimStanding claim={claim} sessionId={sessionId} />
      </button>
    </li>
  );
});

/** A swarm's evidence board: what its agents concluded, by how far each claim has been checked. */
export function SwarmBoard() {
  const gt = useGT();
  const m = useMessages();
  const forum = use(SwarmForumContext);
  const { environmentId, swarmId } = forum;
  const headingId = useId();
  const query = useEnvironmentQuery(swarmBoard({ environmentId, input: { swarmId } }));
  const canWrite = useAtomValue(swarmsBoardWrite.permissionAtom(environmentId));
  const write = useAtomCommand(swarmsBoardWrite);
  // The column the one-column layout shows. All three show where the page is wide enough.
  const [column, setColumn] = useState<SwarmBoardColumn>("dubious");
  const [statement, setStatement] = useState("");
  const [adding, setAdding] = useState(false);
  const board = query.data;

  if (board === null) {
    return (
      <div className="mx-auto min-h-0 w-full max-w-4xl flex-1 px-5 py-4 sm:px-6">
        {query.error === null ? (
          <p className="text-sm text-muted-foreground">
            <T>Loading the board…</T>
          </p>
        ) : (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
            <span>
              <T>The board could not be loaded.</T>
            </span>
            <Button variant="outline" size="sm" onClick={() => query.refresh()}>
              <T>Retry</T>
            </Button>
          </div>
        )}
      </div>
    );
  }

  const columns = swarmBoardColumns(board.claims);
  const tabLabel = (target: SwarmBoardColumn, count: number) =>
    target === "fact"
      ? gt`Fact, ${{ count }} claims`
      : target === "dubious"
        ? gt`Dubious, ${{ count }} claims`
        : gt`False, ${{ count }} claims`;
  const addClaim = async () => {
    if (adding || statement.trim() === "") return;
    setAdding(true);
    const result = await write({ environmentId, input: { swarmId, statement: statement.trim() } });
    setAdding(false);
    if (result._tag === "Success") {
      setStatement("");
      setColumn("dubious");
    } else {
      toastManager.add({
        type: "error",
        title: gt`Could not add the claim`,
        description: swarmFailureMessage(squashAtomCommandFailure(result), m),
      });
    }
  };

  return (
    <div
      tabIndex={-1}
      data-workspace-focus-default
      className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-5 outline-none sm:px-6"
    >
      <div className="@container/board mx-auto flex w-full max-w-4xl flex-col gap-3 pt-1 pb-12">
        {canWrite ? (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void addClaim();
            }}
          >
            <Input
              value={statement}
              maxLength={300}
              aria-label={gt`Add a claim`}
              placeholder={gt`One short statement that can be checked`}
              onChange={(event) => setStatement(event.target.value)}
            />
            <Button type="submit" disabled={adding || statement.trim() === ""}>
              {gt({ context: "button, adds what was typed to the evidence board" })`Add`}
            </Button>
          </form>
        ) : (
          <p className="text-xs text-muted-foreground">
            <T>You can read this board but not change it.</T>
          </p>
        )}
        {board.claims.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>No claims yet. Agents put what they conclude here, with the evidence for it.</T>
          </p>
        ) : null}
        <div className="@min-[40rem]/board:hidden">
          <SwarmTabs
            label={gt`Board column`}
            value={column}
            onChange={setColumn}
            tabs={SWARM_BOARD_COLUMNS.map((target) => ({
              value: target,
              label: (
                <>
                  {swarmBoardColumnLabel(target, m)}
                  <span className="tabular-nums opacity-70">{columns[target].length}</span>
                </>
              ),
              ariaLabel: tabLabel(target, columns[target].length),
            }))}
          />
        </div>
        <div className="grid gap-4 @min-[40rem]/board:grid-cols-3">
          {SWARM_BOARD_COLUMNS.map((target) => (
            <section
              key={target}
              aria-labelledby={`${headingId}-${target}`}
              className={cn("min-w-0", target !== column && "hidden @min-[40rem]/board:block")}
            >
              <h2
                id={`${headingId}-${target}`}
                className="flex items-baseline gap-1.5 text-sm font-semibold"
              >
                {swarmBoardColumnLabel(target, m)}
                <span className="text-xs font-normal text-muted-foreground tabular-nums">
                  {columns[target].length}
                </span>
              </h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {swarmBoardColumnHint(target, m)}
              </p>
              {columns[target].length > 0 ? (
                <ul className="mt-2 flex flex-col gap-2">
                  {columns[target].map((claim) => (
                    <ClaimCard
                      key={claim.number}
                      claim={claim}
                      sessionId={forum.sessionId}
                      onOpen={forum.openClaim}
                    />
                  ))}
                </ul>
              ) : board.claims.length === 0 ? null : (
                <p className="mt-2 text-xs text-muted-foreground">
                  {swarmBoardEmptyText(target, m)}
                </p>
              )}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
