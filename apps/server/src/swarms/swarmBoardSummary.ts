import {
  SwarmBoardColumn,
  SwarmBoardStance,
  type SwarmBoardActor,
  type SwarmBoardClaim,
  type SwarmBoardClaimDetail,
  type SwarmBoardClaimForAgent,
  type SwarmBoardEvidence,
  type SwarmBoardReadResult,
  type SwarmBoardWriteRpcInput,
  type SwarmError,
} from "@t3tools/contracts/swarm";
import * as Schema from "effect/Schema";

// A person's row leaves `authorHandle` empty, as a person's forum post does.
const authorFields = {
  authorKind: Schema.Literals(["agent", "user"]),
  authorHandle: Schema.String,
  authorLabel: Schema.NullOr(Schema.String),
  authorSession: Schema.NullOr(Schema.String),
};
const Author = Schema.Struct(authorFields);
type Author = typeof Author.Type;

export const BoardClaimRow = Schema.Struct({
  number: Schema.Number,
  column: SwarmBoardColumn,
  statement: Schema.String,
  ...authorFields,
  createdAt: Schema.String,
  /** The board seq at which the claim entered `column`. */
  enteredSeq: Schema.Number,
  changedSeq: Schema.Number,
});
export type BoardClaimRow = typeof BoardClaimRow.Type;

/** One row per claim and stance that has evidence. */
export const BoardEvidenceCountRow = Schema.Struct({
  claimNumber: Schema.Number,
  stance: SwarmBoardStance,
  count: Schema.Number,
  newestSeq: Schema.Number,
});
type BoardEvidenceCountRow = typeof BoardEvidenceCountRow.Type;

export const BoardMoveRow = Schema.Struct({
  claimNumber: Schema.Number,
  seq: Schema.Number,
  from: SwarmBoardColumn,
  to: SwarmBoardColumn,
  reason: Schema.String,
  ...authorFields,
  createdAt: Schema.String,
});
export type BoardMoveRow = typeof BoardMoveRow.Type;

export const BoardEvidenceRow = Schema.Struct({
  ordinal: Schema.Number,
  seq: Schema.Number,
  stance: SwarmBoardStance,
  note: Schema.String,
  post: Schema.NullOr(Schema.Number),
  file: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  output: Schema.NullOr(Schema.String),
  ...authorFields,
  createdAt: Schema.String,
});
export type BoardEvidenceRow = typeof BoardEvidenceRow.Type;

const CHECKED_BY_MAX = 8;

/** The evidence that would have to be answered for a claim to stay in `column`. */
const stanceAgainst = (column: SwarmBoardColumn): SwarmBoardStance | undefined =>
  column === "fact" ? "opposes" : column === "false" ? "supports" : undefined;

/** The evidence a claim needs before it can enter `column`. */
export const stanceFor = (column: SwarmBoardColumn): SwarmBoardStance | undefined =>
  column === "fact" ? "supports" : column === "false" ? "opposes" : undefined;

const actorOf = (row: Author): SwarmBoardActor =>
  row.authorKind === "agent"
    ? { handle: row.authorHandle, label: null, session: null }
    : { handle: null, label: row.authorLabel, session: row.authorSession };

const actorKey = (row: Author) =>
  row.authorKind === "agent" ? `agent:${row.authorHandle}` : `user:${row.authorSession ?? ""}`;

/**
 * Board summaries from the claim rows, the evidence counts and the moves of each claim's current
 * stay in its column (`stayMoves`, oldest first). In the order of `claims`.
 */
export const boardClaims = (
  claims: ReadonlyArray<BoardClaimRow>,
  evidence: ReadonlyArray<BoardEvidenceCountRow>,
  stayMoves: ReadonlyArray<Pick<BoardMoveRow, "claimNumber" | "seq" | keyof Author>>,
): ReadonlyArray<SwarmBoardClaim> => {
  const counts = new Map(evidence.map((row) => [`${row.claimNumber}:${row.stance}`, row]));
  const moves = Map.groupBy(stayMoves, (move) => move.claimNumber);
  return claims.map((claim) => {
    const stay = moves.get(claim.number) ?? [];
    const last = stay.at(-1);
    const against = stanceAgainst(claim.column);
    const newestAgainst =
      against === undefined ? 0 : (counts.get(`${claim.number}:${against}`)?.newestSeq ?? 0);
    // A check that predates the evidence against the claim no longer counts.
    const checkedBy = new Map<string, SwarmBoardActor>();
    for (const move of stay) {
      if (move.seq >= newestAgainst && !checkedBy.has(actorKey(move)))
        checkedBy.set(actorKey(move), actorOf(move));
    }
    return {
      number: claim.number,
      column: claim.column,
      statement: claim.statement,
      createdBy: actorOf(claim),
      supporting: counts.get(`${claim.number}:supports`)?.count ?? 0,
      opposing: counts.get(`${claim.number}:opposes`)?.count ?? 0,
      checkedBy: Array.from(checkedBy.values()).slice(0, CHECKED_BY_MAX),
      // Evidence added in the same call as a move shares its seq, so it is never after it.
      contested: last !== undefined && newestAgainst > last.seq,
      placedByPerson: last?.authorKind === "user" && claim.column !== "dubious",
      revision: claim.changedSeq,
    };
  });
};

/** `moves` are the newest of the claim's history, oldest first. */
export const boardClaimDetail = (input: {
  readonly claim: SwarmBoardClaim;
  readonly createdAt: string;
  readonly evidence: ReadonlyArray<BoardEvidenceRow>;
  readonly moves: ReadonlyArray<BoardMoveRow>;
}): SwarmBoardClaimDetail => {
  const against = stanceAgainst(input.claim.column);
  const lastMoveSeq = input.moves.at(-1)?.seq ?? 0;
  return {
    claim: input.claim,
    createdAt: input.createdAt,
    evidence: input.evidence.map((row): SwarmBoardEvidence => ({
      n: row.ordinal,
      stance: row.stance,
      note: row.note,
      post: row.post,
      file: row.file,
      url: row.url,
      output: row.output,
      by: actorOf(row),
      createdAt: row.createdAt,
      unanswered: row.stance === against && row.seq > lastMoveSeq,
    })),
    moves: input.moves.map((move) => ({
      from: move.from,
      to: move.to,
      by: actorOf(move),
      reason: move.reason,
      at: move.createdAt,
    })),
  };
};

const actorForAgent = (actor: SwarmBoardActor) => actor.handle ?? "user";

/** What an agent reads of a claim: actors are a handle or `user`, and zero and false are left out. */
export const claimForAgent = (claim: SwarmBoardClaim): SwarmBoardClaimForAgent => ({
  claim: claim.number,
  column: claim.column,
  statement: claim.statement,
  by: actorForAgent(claim.createdBy),
  supporting: claim.supporting,
  ...(claim.opposing === 0 ? {} : { opposing: claim.opposing }),
  checkedBy: Array.from(new Set(claim.checkedBy.map(actorForAgent))),
  ...(claim.contested ? { contested: true } : {}),
  ...(claim.placedByPerson ? { placedByUser: true } : {}),
});

export const claimDetailForAgent = (
  detail: SwarmBoardClaimDetail,
): NonNullable<SwarmBoardReadResult["claim"]> => ({
  ...claimForAgent(detail.claim),
  evidence: detail.evidence.map((item) => ({
    n: item.n,
    stance: item.stance,
    by: actorForAgent(item.by),
    note: item.note,
    ...(item.post === null ? {} : { post: item.post }),
    ...(item.file === null ? {} : { file: item.file }),
    ...(item.url === null ? {} : { url: item.url }),
    ...(item.output === null ? {} : { output: item.output }),
    createdAt: item.createdAt,
    ...(item.unanswered ? { unanswered: true } : {}),
  })),
  history: detail.moves.map((move) => ({ ...move, by: actorForAgent(move.by) })),
});

/** Why a board write is refused before anything is read, or `undefined` when its shape is valid. */
export const boardWriteRefusal = (
  input: Pick<SwarmBoardWriteRpcInput, "claim" | "statement" | "evidence" | "move">,
): Extract<SwarmError["reason"], "invalid-board-write" | "invalid-evidence"> | undefined => {
  const evidence = input.evidence ?? [];
  if ((input.statement === undefined) === (input.claim === undefined)) return "invalid-board-write";
  if (input.claim !== undefined && evidence.length === 0 && input.move === undefined)
    return "invalid-board-write";
  return evidence.some(
    (item) =>
      item.post === undefined &&
      item.file === undefined &&
      item.url === undefined &&
      item.output === undefined,
  )
    ? "invalid-evidence"
    : undefined;
};

/** Two statements that differ only in case and spacing are the same claim. */
export const statementKey = (statement: string) =>
  statement.trim().replace(/\s+/g, " ").toLowerCase();

const FILE_LINE = /^(.+?)(:\d+(?:-\d+)?)$/;

/** An evidence file reference: the path, and the `:line` or `:line-line` it may end with. */
export const splitFileLine = (reference: string) => {
  const match = FILE_LINE.exec(reference);
  return match === null
    ? { path: reference, line: "" }
    : { path: match[1] ?? reference, line: match[2] ?? "" };
};
