import { useAtomValue } from "@effect/atom-react";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  SWARM_BOARD_COLUMNS,
  swarmBoardColumnLabel,
  swarmBoardMoveBlock,
  swarmEvidenceDraftInput,
  swarmEvidenceMarkdown,
  type SwarmEvidenceDraft,
  type SwarmEvidenceSource,
} from "@t3tools/client-runtime/state/swarmBoard";
import { swarmFailureMessage } from "@t3tools/client-runtime/state/swarms";
import {
  isSwarmError,
  type SwarmBoardClaim,
  type SwarmBoardClaimDetail,
  type SwarmBoardEvidence,
} from "@t3tools/contracts/swarm";
import { T, useGT, useMessages } from "gt-react";
import { use, useId, useState, type ReactNode } from "react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironmentQuery } from "../../state/query";
import { swarmsBoardClaim, swarmsBoardDelete, swarmsBoardWrite } from "../../state/swarms";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SwarmActorName, SwarmClaimStanding } from "./SwarmBoard";
import { SwarmForumContext } from "./swarmForumContext";
import { SwarmMarkdown } from "./SwarmMarkdown";
import { SwarmPostChip } from "./SwarmPostExtras";

const NEW_EVIDENCE: SwarmEvidenceDraft = {
  stance: "supports",
  source: "post",
  value: "",
  note: "",
};
const EVIDENCE_SOURCES = [
  "post",
  "file",
  "url",
  "output",
] as const satisfies ReadonlyArray<SwarmEvidenceSource>;
const HEADING = "text-sm font-semibold";

/** Asks before something is taken off the board, naming the action on its button. */
function ConfirmRemoval({
  open,
  title,
  description,
  action,
  onConfirm,
  onClose,
}: {
  readonly open: boolean;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly action: ReactNode;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description === undefined ? null : (
            <AlertDialogDescription>{description}</AlertDialogDescription>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button
            variant="destructive"
            onClick={() => {
              onClose();
              onConfirm();
            }}
          >
            {action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

function EvidenceList({
  claim,
  title,
  empty,
  items,
  canRemove,
}: {
  readonly claim: number;
  readonly title: ReactNode;
  readonly empty: ReactNode;
  readonly items: ReadonlyArray<SwarmBoardEvidence>;
  readonly canRemove: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const forum = use(SwarmForumContext);
  const { environmentId, swarmId } = forum;
  const remove = useAtomCommand(swarmsBoardDelete);
  const [removing, setRemoving] = useState(false);
  /** The evidence item whose removal is being confirmed. */
  const [confirming, setConfirming] = useState<number | null>(null);
  const roots = [...forum.members.map((member) => member.root), forum.projectRoot];
  const removeLabel = gt({ context: "button, takes one evidence item off a claim" })`Remove`;
  const removeEvidence = async (evidence: number) => {
    setRemoving(true);
    const result = await remove({ environmentId, input: { swarmId, claim, evidence } });
    setRemoving(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not remove the evidence`,
        description: swarmFailureMessage(squashAtomCommandFailure(result), m),
      });
    }
  };
  return (
    <section className="flex flex-col gap-2">
      <h3 className={HEADING}>{title}</h3>
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((evidence) => (
            <li
              key={evidence.n}
              className="flex flex-col gap-1.5 rounded-md border border-border/70 p-2.5"
            >
              {evidence.unanswered ? (
                <div>
                  <Badge variant="warning" size="sm">
                    <T>New since last check</T>
                  </Badge>
                </div>
              ) : null}
              <SwarmMarkdown
                text={swarmEvidenceMarkdown(evidence, roots)}
                authorHandle={evidence.by.handle}
              />
              {evidence.post === null ? null : (
                <div className="flex min-w-0">
                  <SwarmPostChip number={evidence.post} />
                </div>
              )}
              <footer className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <SwarmActorName actor={evidence.by} />
                <time dateTime={evidence.createdAt}>
                  {formatRelativeTimeLabel(evidence.createdAt, m)}
                </time>
                {canRemove ? (
                  <span className="ml-auto">
                    <Button
                      variant="ghost-muted"
                      size="micro"
                      aria-label={gt`Remove evidence`}
                      disabled={removing}
                      onClick={() => setConfirming(evidence.n)}
                    >
                      {removeLabel}
                    </Button>
                  </span>
                ) : null}
              </footer>
            </li>
          ))}
        </ul>
      )}
      <ConfirmRemoval
        open={confirming !== null}
        title={gt`Remove this evidence?`}
        action={removeLabel}
        onConfirm={() => {
          if (confirming !== null) void removeEvidence(confirming);
        }}
        onClose={() => setConfirming(null)}
      />
    </section>
  );
}

function AddEvidenceForm({
  claim,
  prefill,
}: {
  readonly claim: number;
  readonly prefill: SwarmEvidenceDraft | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, swarmId } = use(SwarmForumContext);
  const headingId = useId();
  const problemId = useId();
  const write = useAtomCommand(swarmsBoardWrite);
  const [draft, setDraft] = useState(prefill ?? NEW_EVIDENCE);
  // The field the server would refuse, marked once the form is sent with it.
  const [invalid, setInvalid] = useState<"value" | "note" | null>(null);
  const [adding, setAdding] = useState(false);
  const change = (patch: Partial<SwarmEvidenceDraft>) => {
    setDraft((held) => ({ ...held, ...patch }));
    setInvalid(null);
  };
  const sourceLabel = (source: SwarmEvidenceSource) =>
    source === "post"
      ? gt({ context: "evidence source: a post in the swarm forum" })`Post`
      : source === "file"
        ? gt({ context: "evidence source: a file in an agent's workspace" })`File`
        : source === "url"
          ? gt({ context: "evidence source: a web address" })`Link`
          : gt({ context: "evidence source: pasted command output" })`Output`;
  const valueLabel =
    draft.source === "post"
      ? gt`Post number`
      : draft.source === "file"
        ? gt`Path, with :line if it helps`
        : draft.source === "url"
          ? gt`https://`
          : gt`The command and its output`;
  const valueProblem =
    invalid !== "value"
      ? null
      : draft.source === "url"
        ? gt`A link starts with http:// or https:// and has no spaces`
        : gt`Evidence needs a source: a post in this forum, a file, a link or pasted output.`;
  const submit = async () => {
    const checked = swarmEvidenceDraftInput(draft);
    if (checked.input === null) {
      setInvalid(checked.missing);
      return;
    }
    setAdding(true);
    const result = await write({
      environmentId,
      input: { swarmId, claim, evidence: [checked.input] },
    });
    setAdding(false);
    if (result._tag === "Success") {
      setDraft((held) => ({ ...held, value: "", note: "" }));
    } else {
      toastManager.add({
        type: "error",
        title: gt`Could not add the evidence`,
        description: swarmFailureMessage(squashAtomCommandFailure(result), m),
      });
    }
  };
  return (
    <form
      aria-labelledby={headingId}
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h3 id={headingId} className={HEADING}>
        <T>Add evidence</T>
      </h3>
      <div className="flex flex-wrap gap-2">
        <ToggleGroup
          value={[draft.stance]}
          onValueChange={(next) => {
            if (next[0] === "supports" || next[0] === "opposes") change({ stance: next[0] });
          }}
        >
          <Toggle value="supports">
            {gt({ context: "evidence stance: it backs the claim" })`Supports`}
          </Toggle>
          <Toggle value="opposes">
            {gt({ context: "evidence stance: it goes against the claim" })`Opposes`}
          </Toggle>
        </ToggleGroup>
        <ToggleGroup
          value={[draft.source]}
          onValueChange={(next) => {
            const source = EVIDENCE_SOURCES.find((entry) => entry === next[0]);
            if (source !== undefined) change({ source, value: "" });
          }}
        >
          {EVIDENCE_SOURCES.map((source) => (
            <Toggle key={source} value={source}>
              {sourceLabel(source)}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      {draft.source === "output" ? (
        <Textarea
          rows={3}
          value={draft.value}
          maxLength={2000}
          aria-label={valueLabel}
          aria-invalid={invalid === "value"}
          aria-describedby={valueProblem === null ? undefined : problemId}
          placeholder={valueLabel}
          onChange={(event) => change({ value: event.target.value })}
        />
      ) : (
        <Input
          value={draft.value}
          maxLength={2000}
          inputMode={draft.source === "post" ? "numeric" : undefined}
          aria-label={valueLabel}
          aria-invalid={invalid === "value"}
          aria-describedby={valueProblem === null ? undefined : problemId}
          placeholder={valueLabel}
          onChange={(event) => change({ value: event.target.value })}
        />
      )}
      {valueProblem === null ? null : (
        <p id={problemId} role="alert" className="text-xs text-destructive">
          {valueProblem}
        </p>
      )}
      <div className="flex items-center gap-2">
        <Input
          value={draft.note}
          maxLength={500}
          aria-label={gt`What this shows`}
          aria-invalid={invalid === "note"}
          placeholder={gt`What this shows`}
          onChange={(event) => change({ note: event.target.value })}
        />
        <Button
          type="submit"
          disabled={adding || draft.value.trim() === "" || draft.note.trim() === ""}
        >
          {gt({ context: "button, adds what was typed to the evidence board" })`Add`}
        </Button>
      </div>
    </form>
  );
}

function MoveForm({ claim }: { readonly claim: SwarmBoardClaim }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, swarmId } = use(SwarmForumContext);
  const headingId = useId();
  const write = useAtomCommand(swarmsBoardWrite);
  const [to, setTo] = useState(claim.column);
  const [reason, setReason] = useState("");
  const [moving, setMoving] = useState(false);
  const blocked = swarmBoardMoveBlock(claim, to, m);
  const submit = async () => {
    if (moving || blocked !== null || reason.trim() === "") return;
    setMoving(true);
    const result = await write({
      environmentId,
      // `from` is the column this person was looking at: the server refuses the move if it changed.
      input: {
        swarmId,
        claim: claim.number,
        move: { to, reason: reason.trim(), from: claim.column },
      },
    });
    setMoving(false);
    if (result._tag === "Success") {
      setReason("");
    } else {
      toastManager.add({
        type: "error",
        title: gt`Could not move the claim`,
        description: swarmFailureMessage(squashAtomCommandFailure(result), m),
      });
    }
  };
  return (
    <form
      aria-labelledby={headingId}
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h3 id={headingId} className={HEADING}>
        <T>Move claim</T>
      </h3>
      <ToggleGroup
        aria-labelledby={headingId}
        value={[to]}
        onValueChange={(next) => {
          const column = SWARM_BOARD_COLUMNS.find((entry) => entry === next[0]);
          if (column !== undefined) setTo(column);
        }}
      >
        {SWARM_BOARD_COLUMNS.map((column) => (
          <Toggle key={column} value={column}>
            {swarmBoardColumnLabel(column, m)}
          </Toggle>
        ))}
      </ToggleGroup>
      <div className="flex items-center gap-2">
        <Input
          value={reason}
          maxLength={200}
          aria-label={gt`Why, in one line`}
          placeholder={gt`Why, in one line`}
          onChange={(event) => setReason(event.target.value)}
        />
        <Button type="submit" disabled={moving || blocked !== null || reason.trim() === ""}>
          {to === claim.column ? (
            <T>Record re-check</T>
          ) : (
            gt({ context: "button, moves a claim to another column of the evidence board" })`Move`
          )}
        </Button>
      </div>
      {blocked === null ? null : (
        <p role="status" className="text-xs text-muted-foreground">
          {blocked}
        </p>
      )}
    </form>
  );
}

function ClaimDetail({
  detail,
  prefill,
  canCite,
  onCite,
  onDeleted,
}: {
  readonly detail: SwarmBoardClaimDetail;
  readonly prefill: SwarmEvidenceDraft | null;
  readonly canCite: boolean;
  readonly onCite: (claim: number) => void;
  readonly onDeleted: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  useNowMinute();
  const { environmentId, swarmId, sessionId } = use(SwarmForumContext);
  const canWrite = useAtomValue(swarmsBoardWrite.permissionAtom(environmentId));
  const canDelete = useAtomValue(swarmsBoardDelete.permissionAtom(environmentId));
  const remove = useAtomCommand(swarmsBoardDelete);
  const [deleting, setDeleting] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const { claim } = detail;
  const deleteClaim = async () => {
    setDeleting(true);
    const result = await remove({ environmentId, input: { swarmId, claim: claim.number } });
    setDeleting(false);
    if (result._tag === "Success") {
      onDeleted();
    } else {
      toastManager.add({
        type: "error",
        title: gt`Could not delete the claim`,
        description: swarmFailureMessage(squashAtomCommandFailure(result), m),
      });
    }
  };
  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-1.5">
        <p className="text-sm font-medium break-words whitespace-pre-wrap">{claim.statement}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline">{swarmBoardColumnLabel(claim.column, m)}</Badge>
          {claim.contested ? (
            <Badge variant="warning">
              <T>Contested</T>
            </Badge>
          ) : null}
          <span className="text-xs text-muted-foreground">
            {gt`${{ supporting: claim.supporting }} supporting · ${{ opposing: claim.opposing }} opposing`}
          </span>
        </div>
        <SwarmClaimStanding claim={claim} sessionId={sessionId} detailed />
      </section>
      <EvidenceList
        claim={claim.number}
        title={<T>Supporting evidence</T>}
        empty={<T>No supporting evidence yet.</T>}
        items={detail.evidence.filter((evidence) => evidence.stance === "supports")}
        canRemove={canDelete}
      />
      <EvidenceList
        claim={claim.number}
        title={<T>Opposing evidence</T>}
        empty={<T>No opposing evidence yet.</T>}
        items={detail.evidence.filter((evidence) => evidence.stance === "opposes")}
        canRemove={canDelete}
      />
      {canWrite ? (
        <>
          <AddEvidenceForm claim={claim.number} prefill={prefill} />
          <MoveForm claim={claim} />
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          <T>You can read this board but not change it.</T>
        </p>
      )}
      <section className="flex flex-col gap-2">
        <h3 className={HEADING}>
          <T>History</T>
        </h3>
        <ol className="flex flex-col gap-1.5">
          <li className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <SwarmActorName actor={claim.createdBy} />
            <span>
              {gt({ context: "history entry: the claim was put on the evidence board" })`Added`}
            </span>
            <time dateTime={detail.createdAt}>{formatRelativeTimeLabel(detail.createdAt, m)}</time>
          </li>
          {detail.moves.map((move) => (
            <li
              key={`${move.at}:${move.from}:${move.to}:${move.by.handle ?? move.by.session ?? ""}`}
              className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground"
            >
              <SwarmActorName actor={move.by} />
              {move.from === move.to ? (
                <>
                  <span>
                    {gt({
                      context: "history entry: the claim was checked again and stays in its column",
                    })`Re-checked`}
                  </span>
                  <span>{swarmBoardColumnLabel(move.to, m)}</span>
                </>
              ) : (
                <span>
                  {swarmBoardColumnLabel(move.from, m)}
                  {" → "}
                  {swarmBoardColumnLabel(move.to, m)}
                </span>
              )}
              <span className="text-foreground">{move.reason}</span>
              <time dateTime={move.at}>{formatRelativeTimeLabel(move.at, m)}</time>
            </li>
          ))}
        </ol>
      </section>
      {canCite || canDelete ? (
        <div className="flex flex-wrap gap-2">
          {canCite ? (
            <Button variant="outline" onClick={() => onCite(claim.number)}>
              <T>Cite in forum</T>
            </Button>
          ) : null}
          {canDelete ? (
            <Button
              variant="destructive-outline"
              disabled={deleting}
              onClick={() => setConfirmingDelete(true)}
            >
              <T>Delete claim</T>
            </Button>
          ) : null}
        </div>
      ) : null}
      <ConfirmRemoval
        open={confirmingDelete}
        title={gt`Delete claim ${{ number: claim.number }}?`}
        description={gt`This removes the claim with its evidence and history. Posts that cite it keep the number.`}
        action={<T>Delete claim</T>}
        onConfirm={() => void deleteClaim()}
        onClose={() => setConfirmingDelete(false)}
      />
    </div>
  );
}

/** One claim with its evidence, the forms that change it and its history. */
export function SwarmClaimDialog({
  claim,
  prefill,
  canCite,
  onCite,
  onClose,
  children,
}: {
  readonly claim: number;
  /** What the Add evidence form opens with, when the claim was reached from "Add to board". */
  readonly prefill: SwarmEvidenceDraft | null;
  /** This person can post and the swarm is running. */
  readonly canCite: boolean;
  readonly onCite: (claim: number) => void;
  readonly onClose: () => void;
  /** The dialogs that open from the claim's evidence. */
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, swarmId } = use(SwarmForumContext);
  const query = useEnvironmentQuery(swarmsBoardClaim({ environmentId, input: { swarmId, claim } }));
  // A claim deleted while it is open fails its next fetch; what was loaded is no longer true.
  const gone = isSwarmError(query.failure) && query.failure.reason === "claim-not-found";
  const detail = gone ? null : query.data;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{gt`Claim ${{ number: claim }}`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {detail !== null ? (
            <ClaimDetail
              detail={detail}
              prefill={prefill}
              canCite={canCite}
              onCite={onCite}
              onDeleted={onClose}
            />
          ) : gone ? (
            <p role="alert" className="text-sm">
              {swarmFailureMessage(query.failure, m)}
            </p>
          ) : query.error !== null ? (
            <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
              <span>
                <T>This claim could not be loaded.</T>
              </span>
              <Button variant="outline" size="sm" onClick={() => query.refresh()}>
                <T>Retry</T>
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              <T>Loading claim…</T>
            </p>
          )}
        </DialogPanel>
        {children}
      </DialogPopup>
    </Dialog>
  );
}
