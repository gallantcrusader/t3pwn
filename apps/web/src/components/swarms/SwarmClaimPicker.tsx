import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  EMPTY_SWARM_BOARD,
  swarmBoardColumnLabel,
  type SwarmBoard,
} from "@t3tools/client-runtime/state/swarmBoard";
import { swarmFailureMessage } from "@t3tools/client-runtime/state/swarms";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages } from "gt-react";
import { use, useId, useState } from "react";
import { swarmBoard, swarmsBoardWrite } from "../../state/swarms";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { SwarmForumContext } from "./swarmForumContext";

const heldBoard = <E,>(result: AsyncResult.AsyncResult<SwarmBoard, E>) =>
  AsyncResult.getOrElse(result, () => EMPTY_SWARM_BOARD);

/** Chooses the claim a post becomes evidence for: a new one, or one the board holds. */
export function SwarmClaimPicker({
  onPicked,
  onClose,
}: {
  readonly onPicked: (claim: number) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, swarmId } = use(SwarmForumContext);
  const headingId = useId();
  const board = useAtomValue(swarmBoard({ environmentId, input: { swarmId } }), heldBoard);
  const write = useAtomCommand(swarmsBoardWrite);
  const [statement, setStatement] = useState("");
  const [adding, setAdding] = useState(false);
  const addClaim = async () => {
    if (adding || statement.trim() === "") return;
    setAdding(true);
    const result = await write({ environmentId, input: { swarmId, statement: statement.trim() } });
    setAdding(false);
    if (result._tag === "Success") {
      onPicked(result.value.claim);
    } else {
      toastManager.add({
        type: "error",
        title: gt`Could not add the claim`,
        description: swarmFailureMessage(squashAtomCommandFailure(result), m),
      });
    }
  };
  return (
    <Dialog
      open
      // Stays open while a new claim is written: its claim dialog opens when the write returns.
      onOpenChange={(open) => {
        if (!open && !adding) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Add to board</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            aria-labelledby={headingId}
            className="flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void addClaim();
            }}
          >
            <h3 id={headingId} className="text-sm font-semibold">
              <T>New claim</T>
            </h3>
            <div className="flex items-center gap-2">
              <Input
                value={statement}
                maxLength={300}
                aria-labelledby={headingId}
                placeholder={gt`One short statement that can be checked`}
                onChange={(event) => setStatement(event.target.value)}
              />
              <Button type="submit" disabled={adding || statement.trim() === ""}>
                {gt({ context: "button, adds what was typed to the evidence board" })`Add`}
              </Button>
            </div>
          </form>
          {board.claims.length === 0 ? null : (
            <ul className="flex flex-col gap-1">
              {board.claims.map((claim) => (
                <li key={claim.number}>
                  <button
                    type="button"
                    className="flex w-full min-w-0 items-baseline gap-1.5 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-64"
                    disabled={adding}
                    onClick={() => onPicked(claim.number)}
                  >
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">
                      {gt`claim ${{ number: claim.number }}`}
                    </span>
                    <span className="shrink-0 text-xs font-medium">
                      {swarmBoardColumnLabel(claim.column, m)}:
                    </span>
                    <span className="line-clamp-2 min-w-0 break-words">{claim.statement}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
